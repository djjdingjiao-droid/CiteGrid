import { useEffect, useMemo, useRef, useState } from "react";
import { MethodPicker } from "./MethodPicker";
import { modelBudget, modelLabel, type ModelAccess } from "../smartRequest";
import { operationMessage } from "../clientV2";
import {
  currentRule,
  retireTrial,
  runExtraction,
  validateTrial,
  type ExtractTarget,
  type Trial,
} from "../extraction";
import { formatFieldValue, projectSchema } from "../fieldUtils";
import { allowedTargets, targetIndex } from "../incremental";
import { useI18n } from "../i18n";
import { blockers, hasResult, isExcluded, isProtected } from "../resultReducer";
import {
  alignRows,
  mergeCandidate,
  type AcceptOptions,
  type Candidate,
  type CandidateFields,
} from "../rowAlignment";
import { templateDefinition } from "../templateV2";
import type { TemplatePreset } from "../types";
import type { ResultDoc, Snapshot } from "../typesV2";
import type { Session } from "../useDocumentImport";
import { explain } from "./EvidenceDetails";
import { ModalDialog } from "./ModalDialog";

export interface ExtractionRequest {
  docId: string;
  method?: "smart" | "fixed";
  targets?: ExtractTarget[];
  preset?: TemplatePreset;
}
interface Props {
  session: Session;
  model: ModelAccess;
  dest: ExtractionRequest;
  doc: ResultDoc;
  onClose: () => void;
  accept: (trial: Trial, options: AcceptOptions, signal: AbortSignal) => Promise<void>;
}

const summary = (fields: CandidateFields) =>
  Object.values(fields)
    .map((c) => formatFieldValue(c.value ?? null) || "—")
    .join(" · ")
    .slice(0, 165);
function where(row: { source_refs: { page: number; bbox: number[] }[] }) {
  const ref = row.source_refs[0];
  return ref ? "P" + ref.page + " · " + Math.round(ref.bbox[1] * 100) + "%" : "—";
}

export function MatchRows({
  base,
  p,
  assign,
  change,
  incremental,
}: {
  base: Snapshot;
  p: Candidate;
  assign: Record<string, string>;
  change: (pairs: Record<string, string>) => void;
  incremental: boolean;
}) {
  const zh = useI18n().lang === "zh";
  const raw = alignRows(base, p.rows);
  const problem = new Set([...raw.conflicts, ...raw.added, ...Object.keys(assign)]);
  if (!problem.size && !raw.absent.length) return null;
  return (
    <div className="match-rows">
      <p>
        {zh
          ? "请按原文位置与业务键核实对应关系。旧行默认保留。"
          : "Check source locations and keys. Unmatched existing rows will be kept."}
      </p>
      {p.rows
        .filter((row) => problem.has(row.candidate_id))
        .map((row) => {
          const previous = base.rows.find((r) => r.row_id === assign[row.candidate_id]);
          return (
            <div key={row.candidate_id} className="match-pair">
              <div>
                <small>
                  {zh ? "候选" : "Candidate"} · {where(row)}
                </small>
                <p>{summary(row.fields)}</p>
              </div>
              <div>
                <select
                  className="select-control"
                  aria-label={zh ? "对应已有行" : "Match a row"}
                  value={assign[row.candidate_id] ?? ""}
                  onChange={(e) => change({ ...assign, [row.candidate_id]: e.target.value })}
                >
                  <option value="">{zh ? "请选择…" : "Select…"}</option>
                  <option value="skip">{zh ? "保留旧行，跳过本候选" : "Keep existing and skip"}</option>
                  {!incremental && <option value="new">{zh ? "作为新记录" : "Add as a new row"}</option>}
                  {base.rows.map((r) => (
                    <option key={r.row_id} value={r.row_id}>
                      #{r.order} · {where(r)} · {summary(r.fields)}
                    </option>
                  ))}
                </select>
                {previous && (
                  <p>
                    {summary(previous.fields)} · {Object.values(previous.fields).filter(isProtected).length}{" "}
                    {zh ? "个受保护值" : "protected"}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      {!!raw.absent.length && (
        <details>
          <summary>
            {zh ? "未自动匹配的旧行" : "Unmatched existing rows"} · {raw.absent.length}
          </summary>
          {base.rows
            .filter((r) => raw.absent.includes(r.row_id))
            .map((r) => (
              <p key={r.row_id}>
                #{r.order} · {where(r)} · {summary(r.fields)}
              </p>
            ))}
        </details>
      )}
    </div>
  );
}

export function ResultSample({
  data,
  old,
  keys,
  targets,
}: {
  data: Snapshot;
  old?: Snapshot;
  keys?: string[];
  targets?: ExtractTarget[];
}) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const [all, setAll] = useState(false);
  const t = data.template_snapshot!;
  const main = projectSchema(t.schema, lang).filter((f) => !keys || keys.includes(f.key));
  const showRows = !targets || targets.some((t) => t.scope === "row");
  const cols = showRows ? projectSchema(t.row_schema, lang) : [];
  const ids = new Set(targets?.map((t) => t.row_id).filter(Boolean));
  const selected = ids.size ? data.rows.filter((r) => ids.has(r.row_id)) : data.rows;
  const rows = all ? selected : selected.slice(0, 3);
  const previous = new Map(old?.rows.map((r) => [r.row_id, r.fields]));
  const issues = blockers(data);
  return (
    <div className="result-sample">
      {!!main.length && (
        <table className="record-table">
          <thead>
            <tr>
              <th>{zh ? "基本信息" : "Main fields"}</th>
              {old && <th>{zh ? "原值" : "Previous"}</th>}
              <th>{zh ? "结果" : "Result"}</th>
            </tr>
          </thead>
          <tbody>
            {main.map((f) => (
              <tr key={f.key}>
                <th>{f.label}</th>
                {old && <td>{formatFieldValue(old.fields[f.key]?.value ?? null) || "—"}</td>}
                <td>{formatFieldValue(data.fields[f.key]?.value ?? null) || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!!cols.length && (
        <>
          <div className="region-line">
            <strong>
              {ids.size
                ? zh
                  ? "目标行预览"
                  : "Target rows"
                : zh
                  ? "预览 " + rows.length + " 行，共 " + selected.length + " 行"
                  : "Preview " + rows.length + " of " + selected.length + " rows"}
            </strong>
            {selected.length > 3 && (
              <button className="inline-action" onClick={() => setAll(!all)}>
                {all ? (zh ? "收起" : "Show three") : zh ? "查看全部" : "View all"}
              </button>
            )}
          </div>
          <div className="sample-scroll">
            <table className="record-table">
              <thead>
                <tr>
                  <th>#</th>
                  {cols.map((f) => (
                    <th key={f.key}>{f.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.row_id}>
                    <th>{row.order}</th>
                    {cols.map((f) => (
                      <td key={f.key} className={keys?.includes(f.key) ? "changed-column" : ""}>
                        {keys?.includes(f.key) && previous.has(row.row_id) && (
                          <small className="previous-cell">
                            {zh ? "原值 " : "Before "}
                            {formatFieldValue(previous.get(row.row_id)?.[f.key]?.value ?? null) || "—"} →{" "}
                          </small>
                        )}
                        {formatFieldValue(row.fields[f.key]?.value ?? null) || "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {issues.length > 0 && (
        <p className="grid-error">
          {Array.from(new Set(issues.map((i) => explain(i.code, zh)))).join(" · ")}
        </p>
      )}
    </div>
  );
}

export function ExtractionDialog({ doc, session, dest, onClose, accept, model }: Props) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const { targets: requested, preset } = dest;
  const incoming = templateDefinition(preset ?? currentRule(doc));
  const [method, setMethod] = useState(dest.method ?? incoming.default_method);
  const [trial, setTrial] = useState<Trial>();
  const smart = method === "smart";
  const stale = smart && trial && trial.job.provider_config_revision !== model.revision;
  const current = useRef<Trial | undefined>(undefined);
  const [availablePages, setAvailablePages] = useState(false);
  const [force, setForce] = useState(false),
    [reviewed, setReviewed] = useState(false);
  const [assign, setAssign] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const replacement = !!preset && hasResult(doc);
  const includes = targetIndex(requested);
  const selected = [{ row_id: null, fields: doc.fields, origin: "" }, ...doc.rows].flatMap((r) =>
    Object.entries(r.fields)
      .filter(([k]) => includes(r.row_id, k))
      .map(([key, c]) => ({ row: r, key, c })),
  );
  const protectedCount = selected.filter(
    ({ row, key, c }) => isProtected(c) || row.origin === "manual" || isExcluded(doc, row.row_id, key),
  ).length;
  const targets = trial?.job.targets ?? (requested && allowedTargets(doc, requested, force));
  const nothingSelected = !!requested && !targets?.length;
  const incremental = !!targets;
  const keys = targets?.map((t) => t.key);
  const options: AcceptOptions = {
    incremental,
    targets,
    keys,
    preset,
    force,
    replace: replacement,
    assignments: assign,
    keepUnmatched: true,
    allowZero: true,
    allowPartial: true,
  };
  function reset(applied = false) {
    if (current.current) void retireTrial(session, current.current, applied);
    current.current = undefined;
  }
  useEffect(
    () => () => {
      controller.current?.abort();
      reset();
    },
    [],
  );
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(true);
    setError("");
    try {
      await work(ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) setError(operationMessage(e, zh));
    } finally {
      if (!ctrl.signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  function preview() {
    if (nothingSelected) return;
    void run(async (signal) => {
      const trial = await runExtraction(session, doc, lang, signal, {
        method,
        config: model.config,
        configRevision: smart ? model.revision : 0,
        preset,
        targets,
        force,
        allowPartial: availablePages,
        intent: incremental ? "incremental" : "preview",
      });
      if (signal.aborted) {
        void retireTrial(session, trial);
        return;
      }
      current.current = trial;
      setTrial(trial);
      setReviewed(false);
      setAssign({});
    });
  }
  function submit() {
    void run(async (signal) => {
      if (!trial || stale) return;
      await validateTrial(trial, signal);
      if (signal.aborted) return;
      await accept(trial, options, signal);
      reset(true);
      onClose();
    });
  }
  const result = useMemo(() => {
    if (!trial) return null;
    try {
      const merged = mergeCandidate(doc, trial.base, trial.candidate, options);
      return { merged, error: null };
    } catch (e) {
      return { merged: null, error: operationMessage(e, zh) };
    }
  }, [trial, doc, force, assign, dest, zh]);
  const raw =
    trial && !replacement && doc.rows.length ? alignRows(trial.base, trial.candidate.rows) : undefined;
  const ambiguous = raw && (raw.conflicts.length || raw.added.length || (!incremental && raw.absent.length));
  const mustMatch = !!ambiguous && [...raw!.conflicts, ...raw!.added].some((id) => !assign[id]);
  const next = result?.merged?.next;
  const zero = !!(next && incoming.row_schema.length && !next.rows.length && !incremental);
  const confirm = !!(replacement || force || trial?.candidate.partial || zero || ambiguous);
  const labels = projectSchema([...incoming.schema, ...incoming.row_schema], lang);
  const displayTargets = targets?.length ? targets : requested;
  const targetsText =
    displayTargets && displayTargets.length > 5
      ? [...new Set(displayTargets.map((t) => labels.find((f) => t.key === f.key)?.label))].join("、") +
        " · " +
        displayTargets.length +
        (zh ? " 格" : " cells")
      : displayTargets
          ?.map((t) =>
            [
              t.row_id ? "#" + doc.rows.find((r) => r.row_id === t.row_id)?.order : null,
              labels.find((f) => t.key === f.key)?.label,
            ]
              .filter(Boolean)
              .join(" · "),
          )
          .join("、");
  const blocked = busy || !!stale || !next || mustMatch || (confirm && !reviewed);
  return (
    <ModalDialog
      open
      title={zh ? "提取预览" : "Preview extraction"}
      width="770px"
      onClose={onClose}
      footer={
        <>
          <span className="modal-foot-note">
            {smart
              ? trial
                ? zh
                  ? "确认后直接使用预览，无需再发请求"
                  : "Uses this preview with no further requests"
                : zh
                  ? "预览时才发送文字"
                  : "Text is sent on preview"
              : zh
                ? "在本机处理，不调用模型"
                : "On this device"}
          </span>
          <div className="modal-foot-actions">
            <button className="btn" onClick={onClose}>
              {busy ? (zh ? "停止" : "Stop") : zh ? "取消" : "Cancel"}
            </button>
            {trial ? (
              <>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    reset();
                    setTrial(undefined);
                    setError("");
                  }}
                >
                  {zh ? "返回" : "Back"}
                </button>
                <button key="accept" className="btn btn-primary" disabled={blocked} onClick={submit}>
                  {zh ? "使用这份结果" : "Use results"}
                </button>
              </>
            ) : (
              <button
                key="preview"
                className="btn btn-primary"
                disabled={
                  busy ||
                  nothingSelected ||
                  (doc.sourceStatus === "partial" && !availablePages) ||
                  (smart && (!model.enabled || !modelLabel(model.config)))
                }
                onClick={preview}
              >
                {busy ? (zh ? "提取中…" : "Running…") : zh ? "预览结果" : "Preview"}
              </button>
            )}
          </div>
        </>
      }
    >
      <div className="region-form extraction-body">
        <strong>
          {doc.filename} · {zh ? incoming.name : incoming.name_en}
        </strong>
        {doc.sourceStatus === "partial" && (
          <label className="region-check">
            <input
              type="checkbox"
              checked={availablePages}
              disabled={!!trial || busy}
              onChange={(e) => setAvailablePages(e.target.checked)}
            />
            {zh
              ? "部分页面识别不完整。仅处理可用范围并保留缺口提示"
              : "Some text is unavailable. Process the readable areas and flag gaps."}
          </label>
        )}
        <p>
          {targetsText || (zh ? "整份文档" : "Entire document")} · {doc.page_count} {zh ? "页" : "pages"}
        </p>
        <MethodPicker
          value={method}
          fixed={!!incoming.regions.length}
          model={model}
          disabled={busy || !!trial}
          onChange={(m) => {
            setMethod(m);
            setError("");
          }}
          maximum={trial ? undefined : modelBudget(doc.page_count)}
          readRemote={doc.blocks.some((b) => b.source === "remote_ocr")}
        />
        {stale && (
          <p role="alert" className="grid-error">
            {zh ? "模型配置已变更，请返回重新预览。" : "Model settings changed. Go back and preview again."}
          </p>
        )}
        {replacement ? (
          <p className="grid-error">
            {zh
              ? "切换模板将替换 " + doc.rows.length + " 行、" + protectedCount + " 个受保护值及核对状态。"
              : "Replacing the template affects " +
                doc.rows.length +
                " rows, " +
                protectedCount +
                " protected cells and verification."}
          </p>
        ) : (
          protectedCount > 0 && (
            <label className="region-check">
              <input
                type="checkbox"
                checked={force}
                disabled={!!trial || busy}
                onChange={(e) => setForce(e.target.checked)}
              />
              {zh
                ? "同时重提 " + protectedCount + " 个手改或已确认值（默认跳过）"
                : "Also overwrite " + protectedCount + " protected cells (skipped by default)"}
            </label>
          )
        )}
        {trial && !!ambiguous && (
          <MatchRows
            base={trial.base}
            p={trial.candidate}
            assign={assign}
            incremental={incremental}
            change={(a) => {
              setAssign(a);
              setReviewed(false);
            }}
          />
        )}
        {next && result.merged && !mustMatch && (
          <>
            <ResultSample data={next} old={doc} keys={keys} targets={targets} />
            <p>
              {zh
                ? "将写入 " +
                  result.merged.written +
                  " 格，保留 " +
                  result.merged.protectedCount +
                  " 个受保护值。"
                : result.merged.written +
                  " cells to write. " +
                  result.merged.protectedCount +
                  " protected cells kept."}
            </p>
            {confirm && (
              <label className="region-check">
                <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
                {zero
                  ? zh
                    ? "确认原文为零行，接受空结果"
                    : "The source has zero rows. Accept an empty result"
                  : trial?.candidate.partial
                    ? zh
                      ? "保留未完成部分，稍后核对"
                      : "Keep unresolved results for review"
                    : zh
                      ? "已核对对应关系和覆盖范围，确认应用"
                      : "I checked the mapping and replacement scope"}
              </label>
            )}
          </>
        )}
        {(error || result?.error) && (
          <p role="alert" className="grid-error">
            {error || result?.error}
          </p>
        )}
      </div>
    </ModalDialog>
  );
}
