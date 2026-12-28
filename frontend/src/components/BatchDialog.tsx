import { useMemo, useState } from "react";
import { syncTargets } from "../incremental";
import { overlaps, sameRule, type Reason } from "../batchScope";
import { acceptTrial, failedIds, type Outcome } from "../batchRunner";
import { operationMessage } from "../clientV2";
import { modelBudget } from "../smartRequest";
import { MethodPicker } from "./MethodPicker";
import { enCount, useI18n } from "../i18n";
import { hasResult, isV2 } from "../resultReducer";
import { alignRows } from "../rowAlignment";
import type { BatchTool } from "../useApplyBatch";
import { MatchRows, ResultSample } from "./ExtractionDialog";
import { ModalDialog } from "./ModalDialog";
import "../batch.css";

const descriptions: Record<Reason, [string, string]> = {
  sample: ["示范文档", "Sample"],
  gone: ["已移除", "Removed"],
  busy: ["处理中", "In progress"],
  failed: ["读取失败", "Read failed"],
  unready: ["尚未就绪", "Not ready"],
  partial: ["部分可用", "Partial source"],
  reviewed: ["已核对", "Reviewed"],
  edited: ["有手改", "Edited"],
  processed: ["已有结果", "Processed"],
  other_template: ["已指定其他模板", "Other template"],
  other_batch: ["其他批次", "Other batch"],
  unchecked: ["未勾选", "Not selected"],
};
const statuses: Record<Outcome, [string, string]> = {
  committed: ["成功", "Applied"],
  partial: ["部分完成", "Partial"],
  conflict: ["需处理", "Needs attention"],
  failed: ["失败", "Failed"],
  skipped: ["已跳过", "Skipped"],
  cancelled: ["已取消", "Cancelled"],
};
type Props = { batch: BatchTool };
function Range({ batch }: Props) {
  const { lang } = useI18n(),
    zh = lang === "zh",
    i = zh ? 0 : 1;
  const setup = batch.setup!,
    scope = batch.scope!;
  const { choices, selected, recommended, skipped } = scope;
  const byId = new Map(choices.map((c) => [c.doc.doc_id, c]));
  const sample = setup.sample ? byId.get(setup.sample)?.doc : undefined;
  const selectedSet = new Set(selected);
  const pages = selected.reduce((n, id) => n + (byId.get(id)?.doc.page_count ?? 0), 0);
  const overlap = overlaps(scope);
  const set = (id: string, on: boolean) => {
    const ids = new Set(selected);
    if (on) ids.add(id);
    else ids.delete(id);
    batch.select(ids);
  };
  const others = skipped.filter((item) => item.reason !== "sample");
  const render = (id: string) => {
    const c = byId.get(id);
    if (!c)
      return (
        <div key={id} className="batch-item">
          {descriptions.gone[i]}
        </div>
      );
    const { doc, risks } = c;
    const on = selectedSet.has(id);
    const origin = c.disabled
      ? [descriptions[c.disabled][i]]
      : risks.length
        ? risks.map((r) => descriptions[r][i])
        : [
            recommended.includes(id)
              ? zh
                ? "推荐"
                : "Recommended"
              : doc.import_batch_id !== sample?.import_batch_id
                ? descriptions.other_batch[i]
                : zh
                  ? "就绪"
                  : "Ready",
          ];
    return (
      <div key={id} className={"batch-item" + (c.disabled ? " disabled" : "")}>
        <label className="batch-choice">
          <input
            type="checkbox"
            checked={on}
            disabled={!!c.disabled || !!batch.busy || setup.retry}
            onChange={(e) => set(id, e.target.checked)}
          />
          <span title={doc.filename}>{doc.filename}</span>
          <small>
            {setup.syncKeys && isV2(doc) && (
              <>
                {syncTargets(doc, setup.syncKeys, setup.syncMode).length} {zh ? "格" : "cells"} ·{" "}
              </>
            )}
            {doc.page_count} {zh ? "页" : "p."}
          </small>
          <span className={risks.length ? "batch-risk" : ""}>{origin.join(" · ")}</span>
        </label>
        {on && !!risks.length && (
          <div className="batch-consent">
            <span>
              {doc.template_snapshot?.name || "—"} · v{doc.binding?.template_revision ?? 0} ·{" "}
              {zh ? "结果版本 " : "Result v"}
              {doc.result_revision}
              {" · "}
              {zh ? (doc.rows?.length ?? 0) + " 行" : enCount(doc.rows?.length ?? 0, "row")} ·{" "}
              {zh ? "手改 " : "Edited "}
              {c.edited} · {zh ? "核对 " : "Reviewed "}
              {doc.verified ? (zh ? "整份" : "document") : c.confirmed}
            </span>
            <label className="region-check">
              <input
                type="checkbox"
                disabled={!!batch.busy}
                checked={setup.approved.has(id)}
                onChange={(e) => batch.approve(id, e.target.checked)}
              />
              {c.replace
                ? zh
                  ? "替换此文档的模板和结果"
                  : "Replace this document’s template and results"
                : risks.includes("other_template")
                  ? zh
                    ? "允许更换此文档的模板"
                    : "Change this document’s template"
                  : risks.includes("partial")
                    ? zh
                      ? "仅处理可用范围，保留缺口提示"
                      : "Process available pages and flag gaps"
                    : setup.syncKeys && setup.syncMode === "force"
                      ? zh
                        ? "允许覆盖所选字段的手改和已确认值"
                        : "Overwrite edits and confirmations in these fields"
                      : zh
                        ? "更新未保护的值，重新核对结果"
                        : "Update unprotected cells and review again"}
            </label>
          </div>
        )}
      </div>
    );
  };
  return (
    <>
      <div className="batch-meta">
        <strong>
          {sample
            ? zh
              ? "样本 1 份，待应用 " + selected.length + " 份"
              : "1 sample · " + selected.length + " targets"
            : zh
              ? "待应用 " + selected.length + " 份"
              : selected.length + " targets"}
        </strong>
        <span>{zh ? pages + " 页" : enCount(pages, "page")}</span>
      </div>
      {setup.syncKeys && (
        <p>
          {setup.syncMode === "force"
            ? zh
              ? "强制重提指定字段，覆盖其中已有的手改和确认。已排除的格及运行中新增的修改会保留。"
              : "Overwrite edits and confirmations in the selected fields. Exclusions and changes made while running are kept."
            : setup.syncMode === "refresh"
              ? zh
                ? "仅重提指定字段，保留手改、已确认和已排除的值。"
                : "Update only these fields. Edits, confirmations and exclusions are kept."
              : zh
                ? "仅补提同模板中待补提或说明已变更的单元格。保留当前行顺序，跳过手改、已确认和已排除的值。"
                : "Only pending or changed cells in this template. Keeps row order, edits, confirmations and exclusions."}{" "}
          <strong>
            {[...setup.preset.schema, ...(setup.preset.row_schema ?? [])]
              .filter((f) => setup.syncKeys!.includes(f.key))
              .map((f) => (zh ? f.label : f.label_en || f.label))
              .join(zh ? "、" : ", ")}
          </strong>
        </p>
      )}
      <MethodPicker
        value={setup.method}
        onChange={batch.selectMethod}
        model={batch.model}
        disabled={!!batch.busy}
        fixed={!!setup.preset.regions?.length}
        readRemote={selected.some((id) => byId.get(id)?.doc.blocks.some((b) => b.source === "remote_ocr"))}
        maximum={selected.reduce((n, id) => n + modelBudget(byId.get(id)?.doc.page_count ?? 1), 0)}
      />
      {sample && (
        <div className="batch-sample">
          {zh ? "示范文档" : "Sample"}　<strong>{sample.filename}</strong>　
          {zh ? "保留现有结果" : "Kept as is"}
        </div>
      )}
      {!setup.retry && (
        <div className="batch-tools">
          <span>
            {scope.explicit
              ? zh
                ? "已按勾选范围选择"
                : "Using your selection"
              : zh
                ? "已选择推荐文档"
                : "Recommended documents selected"}
          </span>
          {scope.explicit && !!recommended.length && (
            <button
              className="inline-action"
              disabled={!!batch.busy}
              onClick={() => batch.select(new Set(), true)}
            >
              {zh ? "选择推荐" : "Recommended"} ({recommended.length})
            </button>
          )}
          {!!selected.length && (
            <button className="inline-action" disabled={!!batch.busy} onClick={() => batch.select(new Set())}>
              {zh ? "清空勾选" : "Clear"}
            </button>
          )}
        </div>
      )}
      {overlap.map(([id, source]) => (
        <div key={id + source} className="batch-risk">
          {byId.get(id)?.doc.filename}
          {zh ? " 包含 " : " includes "}
          {byId.get(source)?.doc.filename}
          {zh ? "，同时处理会产生重复记录。" : " — processing both may duplicate rows."}
          <button className="inline-action" disabled={!!batch.busy} onClick={() => set(source, false)}>
            {zh ? "排除原件" : "Exclude original"}
          </button>
        </div>
      ))}
      {!selected.length && (
        <p className="batch-empty">
          {zh
            ? "没有可自动加入的文档。请手动勾选，或关闭后继续导入。"
            : "No eligible documents selected. Choose from the list or close to import more."}
        </p>
      )}
      <div className="batch-list">
        {choices
          .filter(
            (c) =>
              c.doc.doc_id !== scope.sample_id &&
              (selectedSet.has(c.doc.doc_id) || (!setup.retry && !c.disabled)),
          )
          .map((c) => render(c.doc.doc_id))}
        {others
          .filter((item) => item.reason === "gone" || byId.get(item.doc_id)?.disabled)
          .map((item) => render(item.doc_id))}
      </div>
      {!!selected.length && (
        <label className="batch-preview-pick">
          {zh ? "先试提" : "Preview first"}
          <select
            className="select-control"
            value={batch.target}
            onChange={(e) => batch.previewOn(e.target.value)}
            disabled={!!batch.busy}
          >
            {selected.map((id) => (
              <option key={id} value={id}>
                {byId.get(id)!.doc.filename}
              </option>
            ))}
          </select>
        </label>
      )}
      {!batch.canPreview && !!selected.length && (
        <p className="batch-risk">
          {zh
            ? "请确认上方文档的变更范围，或取消勾选。"
            : "Confirm the changes for each affected document or deselect it."}
        </p>
      )}
    </>
  );
}

function Comparison({ batch }: Props) {
  const zh = useI18n().lang === "zh",
    plan = batch.plan!,
    trial = batch.trial!;
  const { base, candidate } = trial;
  const [checked, setChecked] = useState(false);
  const [assign, setAssign] = useState<Record<string, string>>({});
  const isSame = sameRule(base, plan.template_snapshot);
  const match = isSame && base.rows.length && candidate.rows.length ? alignRows(base, candidate.rows) : null;
  const targets = plan.per_doc_baselines[base.doc_id].targets;
  const ambiguous =
    !!match && !!(match.conflicts.length || match.added.length || (!targets && match.absent.length));
  const zero = !targets && !!plan.template_snapshot.row_schema.length && candidate.rows.length === 0;
  const partial =
    candidate.partial || !!candidate.coverage.missing_ranges.length || candidate.coverage.truncated;
  const confirm = zero || partial || ambiguous;
  const approved = { allowZero: zero, allowPartial: partial, assignments: assign, keepUnmatched: ambiguous };
  const preview = useMemo(() => {
    try {
      return { data: acceptTrial(plan, trial, base, approved) };
    } catch (e) {
      return { problem: operationMessage(e, zh) };
    }
  }, [plan, trial, assign, zh]);
  const count = plan.selected_ids.length;
  const hasPrevious = hasResult(base);
  return (
    <ModalDialog
      open
      width="740px"
      title={
        (batch.resolving ? (zh ? "核对结果" : "Review") : zh ? "试提结果" : "Preview") + " · " + base.filename
      }
      onClose={batch.close}
      footer={
        <>
          <button className="btn" disabled={!!batch.busy} onClick={batch.back}>
            {batch.resolving ? (zh ? "返回" : "Back") : zh ? "调整范围" : "Change selection"}
          </button>
          <button
            className="btn btn-primary"
            disabled={
              !!batch.busy ||
              (plan.method === "smart" && batch.model.revision !== plan.provider_config_revision) ||
              !preview.data ||
              (confirm && !checked)
            }
            onClick={() => void (batch.resolving ? batch.resolve(approved) : batch.run(approved))}
          >
            {batch.resolving
              ? zh
                ? "仅应用到此文档"
                : "Apply to this document"
              : zh
                ? "确认应用到 " + count + " 份"
                : "Apply to " + enCount(count, "document")}
          </button>
        </>
      }
    >
      <div className="batch-body">
        {plan.method === "smart" && (
          <MethodPicker
            value={plan.method}
            fixed={false}
            model={batch.model}
            maximum={
              batch.resolving
                ? undefined
                : plan.selected_ids
                    .filter((id) => id !== base.doc_id)
                    .reduce(
                      (n, id) =>
                        n +
                        modelBudget(
                          Object.keys(plan.per_doc_baselines[id].base.text_revision_by_page).length,
                        ),
                      0,
                    )
            }
          />
        )}
        {!batch.resolving && (
          <p>
            {count === 1
              ? zh
                ? "确认后直接使用这份试提结果。"
                : "This preview will be used as is."
              : zh
                ? "确认后将直接使用这份试提结果，其余 " + (count - 1) + " 份按同一规则提取。"
                : "This preview will be used as is. " +
                  (count - 1) +
                  " more documents will be processed with the same rule."}
          </p>
        )}
        {hasPrevious && (
          <details open={!isSame}>
            <summary>
              {zh ? "原结果" : "Previous result"} · {base.template_snapshot?.name}
            </summary>
            <ResultSample data={base} />
          </details>
        )}
        {ambiguous && (
          <MatchRows
            base={base}
            p={candidate}
            assign={assign}
            incremental={!!targets}
            change={(pairs) => {
              setAssign(pairs);
              setChecked(false);
            }}
          />
        )}
        {preview.data && (
          <>
            <ResultSample
              data={preview.data.next}
              old={hasPrevious && isSame ? base : undefined}
              targets={targets}
              keys={
                plan.sync_keys ??
                (isSame
                  ? [...plan.template_snapshot.schema, ...plan.template_snapshot.row_schema].map((f) => f.key)
                  : undefined)
              }
            />
            {!!preview.data.protectedCount && (
              <span>
                {zh ? "将保留 " : "Keeping "}
                {preview.data.protectedCount}
                {zh ? " 个受保护值" : " protected cells"}
              </span>
            )}
            {confirm && (
              <label className="region-check">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                {zero
                  ? zh
                    ? "确认使用 0 行结果，原有行将被替换"
                    : "Accept 0 rows and replace existing rows"
                  : partial
                    ? zh
                      ? "只接受可用部分，保留待处理问题"
                      : "Use the safe subset and keep outstanding issues"
                    : zh
                      ? "已检查行对应关系，保留未匹配旧行"
                      : "I checked row matches. Keep unmatched previous rows."}
              </label>
            )}
          </>
        )}
        {(preview.problem || batch.message) && (
          <p className="grid-error" role="alert">
            {preview.problem || batch.message}
          </p>
        )}
      </div>
    </ModalDialog>
  );
}

function Progress({ batch }: Props) {
  const zh = useI18n().lang === "zh",
    i = zh ? 0 : 1;
  const { plan, results, progress } = batch;
  if (!plan) return null;
  const done = results ?? [...progress.values()].filter((r) => r != null);
  const reports = new Map(done.map((item) => [item.doc_id, item]));
  const counts = (Object.keys(statuses) as Outcome[])
    .map((status) => {
      const n = done.filter((it) => it.status === status).length;
      return n ? statuses[status][i] + " " + n + (zh ? " 份" : "") : "";
    })
    .filter(Boolean);
  const failures = failedIds(done);
  const resolve = results?.some((r) => r.held);
  return (
    <ModalDialog
      open
      title={results ? (zh ? "批量结果" : "Batch results") : zh ? "正在应用" : "Applying"}
      width="690px"
      onClose={batch.close}
      footer={
        <>
          {results && batch.canUndo && (
            <button className="inline-action" disabled={!!batch.busy} onClick={() => void batch.undo()}>
              {zh ? "撤销本批" : "Undo batch"}
            </button>
          )}
          {!results && (
            <button className="btn" onClick={batch.stop}>
              {zh ? "取消剩余任务" : "Cancel remaining"}
            </button>
          )}
          {results && !!failures.length && (
            <button className="btn" disabled={!!batch.busy} onClick={batch.retry}>
              {zh ? "仅重试失败项" : "Retry failed only"} ({failures.length})
            </button>
          )}
          <button className="btn btn-primary" onClick={batch.close}>
            {results ? (zh ? "完成" : "Done") : zh ? "后台处理" : "Run in background"}
          </button>
        </>
      }
    >
      <div className="batch-body">
        <div className="batch-meta" role="status">
          <strong>{counts.join(zh ? "，" : " · ") || (zh ? "正在准备…" : "Preparing…")}</strong>
          <span>
            {plan.sample_id ? (zh ? "样本 1 份 · " : "1 sample · ") : ""}
            {done.length} / {plan.selected_ids.length}
          </span>
        </div>
        {!results && <progress max={plan.selected_ids.length} value={done.length} />}
        {resolve && (
          <p className="batch-risk">
            {zh
              ? "关闭后将放弃未确认的候选，原结果保持不变。"
              : "Closing discards unconfirmed proposals. Previous results will be kept."}
          </p>
        )}
        <div className="batch-list">
          {plan.selected_ids.map((id) => {
            const r = reports.get(id),
              d = plan.per_doc_baselines[id].base;
            const active = progress.has(id);
            return (
              <div className="batch-item" key={id}>
                <div className="batch-meta">
                  <span>{d.filename}</span>
                  <strong className={r?.code ? "batch-risk" : ""}>
                    {r
                      ? statuses[r.status][i]
                      : active
                        ? zh
                          ? "提取中"
                          : "Running"
                        : zh
                          ? "等待中"
                          : "Waiting"}
                  </strong>
                </div>
                {r && (
                  <div className="batch-meta">
                    {r.code ? (
                      <span>{operationMessage(new Error(r.code), zh)}</span>
                    ) : (
                      <span>
                        {plan.template_snapshot.structure === "single"
                          ? zh
                            ? "文档字段"
                            : "Document fields"
                          : zh
                            ? "写入 " + r.rows + " 行"
                            : enCount(r.rows, "row")}
                        {!!r.protectedCount &&
                          (zh
                            ? " · 保留 " + r.protectedCount + " 格"
                            : " · Kept " + enCount(r.protectedCount, "cell"))}
                      </span>
                    )}
                    {r.held && results && (
                      <button className="inline-action" onClick={() => batch.inspect(r.held!)}>
                        {zh ? "核对候选" : "Review"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </ModalDialog>
  );
}

export function BatchDialog({ batch }: Props) {
  const zh = useI18n().lang === "zh";
  const { visible, setup, busy } = batch;
  if (!setup || !visible) return null;
  if (batch.resolving) return <Comparison batch={batch} key={batch.resolving.job.request_id} />;
  if (busy === "running" || batch.results) return <Progress batch={batch} />;
  if (batch.trial) return <Comparison batch={batch} key={batch.trial.job.request_id} />;
  return (
    <ModalDialog
      open
      title={
        (setup.retry ? (zh ? "重试失败项" : "Retry failed") : zh ? "批量应用" : "Apply to documents") +
        " · " +
        (zh ? setup.preset.name : setup.preset.name_en)
      }
      width="690px"
      onClose={batch.close}
      footer={
        <>
          <button className="btn" onClick={batch.close}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button
            className="btn btn-primary"
            disabled={!!busy || !batch.canPreview}
            onClick={() => void batch.preview()}
          >
            {busy === "preview" ? (zh ? "正在试提…" : "Previewing…") : zh ? "试提一份" : "Preview one"}
          </button>
        </>
      }
    >
      <div className="batch-body">
        <Range batch={batch} />
        {batch.message && (
          <p className="grid-error" role="alert">
            {batch.message}
          </p>
        )}
      </div>
    </ModalDialog>
  );
}

export function BatchAction({ batch }: Props) {
  const zh = useI18n().lang === "zh";
  const failed = batch.history.filter((item) => item.status === "failed").length;
  if (!batch.enabled) return null;
  if (batch.setup && !batch.visible)
    return (
      <button className="inline-action" type="button" onClick={batch.show}>
        {batch.busy ? (zh ? "查看批量进度" : "Batch progress") : zh ? "查看批量结果" : "Batch results"}
      </button>
    );
  if (!batch.canUndo && !failed) return null;
  return (
    <div className="batch-history">
      {!!failed && (
        <button className="inline-action" onClick={batch.retry}>
          {zh ? "重试失败项" : "Retry failed"} ({failed})
        </button>
      )}
      {batch.canUndo && (
        <button className="inline-action" onClick={() => void batch.undo()} disabled={!!batch.busy}>
          {zh ? "撤销上次批量应用" : "Undo last batch"}
        </button>
      )}
    </div>
  );
}
