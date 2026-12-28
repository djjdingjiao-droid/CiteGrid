import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sameRule } from "../batchScope";
import { versionPatch } from "../batchRunner";
import { cancelJob, lookupRequest, operationMessage, readJob } from "../clientV2";
import { templateDigest, validateTrial } from "../extraction";
import { formatFieldValue } from "../fieldUtils";
import { enCount, useI18n } from "../i18n";
import { pendingExtraction, recoverRequest, type Recovered } from "../requestRecovery";
import { blockers, hasResult, isProtected, isV2 } from "../resultReducer";
import { mergeCandidate, type Candidate } from "../rowAlignment";
import type { DocState, TemplatePreset } from "../types";
import type { Session } from "../useDocumentImport";
import { ResultSample } from "./ExtractionDialog";
import { ModalDialog } from "./ModalDialog";

interface Props {
  session: Session;
  configRevision: number;
  docs: DocState[];
  rule: (id: string) => TemplatePreset | undefined;
  refresh: () => Promise<void>;
}
type Entry = Recovered & { preset?: TemplatePreset };
const labels: Record<string, [string, string]> = {
  staged: ["可核对", "Ready to review"],
  stale: ["版本已变，仅可比较", "Changed · compare only"],
  running: ["处理中", "Running"],
  unknown: ["未找到回执，可能已计费", "Unknown · charges may apply"],
  expired: ["候选已过期", "Expired"],
  cancelled: ["已取消", "Cancelled"],
  failed: ["提取失败", "Failed"],
  discarded: ["已放弃", "Discarded"],
  applied: ["已保存", "Saved"],
};

function Values({ candidate }: { candidate: Candidate }) {
  const zh = useI18n().lang === "zh";
  const items = [candidate.fields, ...candidate.rows.slice(0, 3).map((r) => r.fields)];
  return (
    <div>
      <p>
        {zh ? "暂存值，仅供对照" : "Staged values for comparison"} ·{" "}
        {zh ? candidate.rows.length + " 行" : enCount(candidate.rows.length, "row")}
      </p>
      {items
        .filter((fields) => Object.keys(fields).length > 0)
        .map((fields, i) => (
          <p key={i}>
            {Object.entries(fields)
              .map(([k, c]) => k + " " + formatFieldValue(c.value ?? null))
              .join(" · ")}
          </p>
        ))}
    </div>
  );
}

export function RequestRecovery(props: Props) {
  const { session, docs } = props;
  const zh = useI18n().lang === "zh";
  const [entries, setEntries] = useState<Entry[]>([]);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const current = useRef(props);
  current.current = props;
  const inspect = useCallback(async (signal?: AbortSignal) => {
    const { session, rule, docs } = current.current;
    if (!session.db.current || !session.sessionId || !session.caps?.features.tables) return;
    const pending = (await session.db.current.jobs(session.sessionId)).filter(pendingExtraction);
    const found: Entry[] = [];
    for (const job of pending) {
      if (signal?.aborted) return;
      const doc = docs.find((d) => d.doc_id === job.doc_id);
      const preset = job.template_id ? rule(job.template_id) : undefined;
      const key = preset ? await templateDigest(preset) : undefined;
      const recovered = await recoverRequest(
        job,
        isV2(doc) ? doc : undefined,
        key,
        {
          lookup: (id) => lookupRequest(id, signal),
          inspect: (id) => readJob<Candidate>(id, signal),
        },
        current.current.configRevision,
      );
      if (signal?.aborted) return;
      if (["failed", "expired", "cancelled", "discarded"].includes(recovered.status))
        await session.db.current.recordJob({ ...job, status: recovered.status });
      found.push({ ...recovered, preset });
    }
    if (!signal?.aborted) setEntries(found);
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    void inspect(ctrl.signal).catch(() => {
      if (!ctrl.signal.aborted) current.current.session.setProblem("RESTORE_PENDING");
    });
    return () => ctrl.abort();
  }, [session.sessionId, inspect]);
  const trial = chosen?.trial,
    job = chosen?.job,
    rule = chosen?.preset;
  const doc = docs.find((d) => d.doc_id === job?.doc_id);
  const result = useMemo(() => {
    if (!trial || !isV2(doc) || !rule || !job) return null;
    try {
      if (job.method === "smart" && (job.provider_config_revision ?? 0) !== props.configRevision)
        throw new Error("REVISION_CONFLICT");
      if (doc.result_revision !== trial.base.result_revision || doc.active_job_id)
        throw new Error("REVISION_CONFLICT");
      const same = sameRule(doc, rule);
      const incremental = !!job.targets;
      if (incremental && !same) throw new Error("REVISION_CONFLICT");
      const changes = mergeCandidate(doc, trial.base, trial.candidate, {
        preset: same ? undefined : rule,
        incremental,
        force: !!job.force,
        targets: job.targets,
        keys: job.targets?.map((t) => t.key),
        replace: !same && hasResult(doc),
        batchId: job.batch_id,
        allowZero: true,
        allowPartial: same,
      });
      if (!same && blockers(changes.next).length) throw new Error("PARTIAL_REPLACEMENT");
      if (job.batch_id)
        versionPatch(
          doc,
          changes.next,
          changes.undo,
          !same || (!changes.next.rows.length && !!doc.rows.length),
        );
      return { changes, same };
    } catch (e) {
      return { message: operationMessage(e, zh) };
    }
  }, [trial, doc, rule, job, zh, props.configRevision]);

  function remove(entry: Entry) {
    setEntries((items) => items.filter((j) => j.job.request_id !== entry.job.request_id));
    setChosen(undefined);
    setError("");
  }
  async function act(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(operationMessage(e, zh));
    } finally {
      setBusy(false);
    }
  }
  async function discard(entry: Entry) {
    if (pendingExtraction(entry.job)) {
      if (
        !window.confirm(
          zh
            ? "放弃此请求的候选？其他窗口也将无法使用，已发请求可能仍会计费。"
            : "Discard this candidate for all windows? Sent requests may still incur a charge.",
        )
      )
        return;
      if (entry.job.job_id) await cancelJob(entry.job.job_id).catch(() => {});
      await session.db.current?.recordJob({ ...entry.job, status: "discarded" });
    }
    remove(entry);
  }
  async function apply() {
    if (!chosen || !trial || !rule || !job || !isV2(doc) || !result?.changes) return;
    await validateTrial(trial);
    const currentRule = current.current.rule(rule.id);
    if (
      !currentRule ||
      !job.template_fingerprint ||
      (await templateDigest(currentRule)) !== job.template_fingerprint
    )
      throw new Error("REVISION_CONFLICT");
    const { next, undo, protectedCount } = result.changes;
    await session.commitAtomic(doc, next, {
      undo,
      job: { ...trial.job, status: "applied" },
      batch: job.batch_id
        ? {
            session_id: job.session_id,
            batch_id: job.batch_id,
            sample_id: job.sample_id ?? "",
            doc_id: doc.doc_id,
            created: job.created ?? Date.now(),
            status: next.run_state === "partial" ? "partial" : "committed",
            rows: next.rows.length,
            skipped: protectedCount,
            template_id: rule.id,
            template_revision: rule.template_revision,
            method: trial.candidate.method,
            sync_keys: job.targets?.map((t) => t.key),
            sync_mode: job.force ? "force" : undefined,
          }
        : undefined,
    });
    await cancelJob(trial.job.job_id).catch(() => {});
    remove(chosen);
    await props.refresh();
  }
  if (!entries.length) return null;
  const count =
    doc && isV2(doc)
      ? [doc.fields, ...doc.rows.map((r) => r.fields)].flatMap(Object.values).filter(isProtected).length
      : 0;
  return (
    <div className="session-notice">
      <span>
        {zh
          ? "上次提取有未处理回执，未重新发出请求。"
          : "Unfinished extractions found. No requests repeated."}
      </span>
      <button
        className="inline-action"
        onClick={() => {
          setOpen(true);
          setChosen(undefined);
        }}
      >
        {zh ? "查看回执" : "Review receipts"} ({entries.length})
      </button>
      {open && (
        <ModalDialog
          open
          title={zh ? "恢复提取" : "Recover extraction"}
          width="680px"
          onClose={() => setOpen(false)}
          footer={
            <>
              {chosen ? (
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setChosen(undefined);
                    setError("");
                  }}
                >
                  {zh ? "返回" : "Back"}
                </button>
              ) : (
                <button className="btn" disabled={busy} onClick={() => void act(() => inspect())}>
                  {zh ? "重新查回执" : "Check again"}
                </button>
              )}
              {chosen && result?.changes && (
                <button className="btn btn-primary" disabled={busy} onClick={() => void act(apply)}>
                  {!result.same && doc && hasResult(doc)
                    ? zh
                      ? "替换此文档的模板和结果"
                      : "Replace this template and results"
                    : !result.changes.next.rows.length && rule?.row_schema?.length
                      ? zh
                        ? "接受此文档的 0 行结果"
                        : "Accept zero rows"
                      : zh
                        ? "确认仅应用到此文档"
                        : "Apply to this document only"}
                </button>
              )}
            </>
          }
        >
          <div className="batch-body">
            {chosen ? (
              <>
                <strong>{doc?.filename}</strong>
                {job?.force && (
                  <div className="batch-risk">
                    {zh
                      ? "强制重提会覆盖目标字段的旧值，包括手改与已确认值。"
                      : "Forced extraction replaces the previous values, including edits and confirmations."}{" "}
                    {[...new Set(job.targets?.map((t) => t.key))].join(", ")}
                  </div>
                )}
                {!result?.same && doc && hasResult(doc) && (
                  <div className="batch-risk">
                    {zh
                      ? "替换影响原有 " +
                        (doc.rows?.length ?? 0) +
                        " 行、" +
                        count +
                        " 个受保护值和核对状态。"
                      : "Replacement affects " +
                        enCount(doc.rows?.length ?? 0, "row") +
                        ", " +
                        enCount(count, "protected cell") +
                        " and review status."}
                  </div>
                )}
                {isV2(doc) && hasResult(doc) && (
                  <details>
                    <summary>{zh ? "当前结果" : "Current result"}</summary>
                    <ResultSample data={doc} />
                  </details>
                )}
                {result?.changes ? (
                  <ResultSample data={result.changes.next} />
                ) : (
                  (chosen.candidate ?? trial?.candidate) && (
                    <Values candidate={(chosen.candidate ?? trial?.candidate)!} />
                  )
                )}
                {result?.message && <p className="grid-error">{result.message}</p>}
              </>
            ) : (
              entries.map((entry) => (
                <div key={entry.job.request_id} className="backup-item">
                  <span>
                    {docs.find((d) => d.doc_id === entry.job.doc_id)?.filename ??
                      (zh ? "原件已失效" : "Source unavailable")}{" "}
                    · {labels[entry.status][zh ? 0 : 1]}
                  </span>
                  {(entry.trial || entry.candidate) && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => setChosen(entry)}>
                      {zh ? "比较" : "Compare"}
                    </button>
                  )}
                  <button
                    className="inline-action"
                    disabled={busy}
                    onClick={() => void act(() => discard(entry))}
                  >
                    {pendingExtraction(entry.job) ? (zh ? "放弃" : "Discard") : zh ? "知道了" : "Dismiss"}
                  </button>
                </div>
              ))
            )}
            {error && (
              <p role="alert" className="grid-error">
                {error}
              </p>
            )}
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
