import { useState } from "react";
import { useI18n } from "../i18n";
import { hasResult, isExcluded } from "../resultReducer";
import type { Issue, ResultDoc, Target } from "../typesV2";
import { explain } from "./EvidenceDetails";
import { ModalDialog } from "./ModalDialog";
import type { Change } from "./RecordTable";

export function ReviewIssues({
  doc: d,
  change,
  select,
}: {
  doc: ResultDoc;
  change: Change;
  select: (t: Target) => void;
}) {
  const zh = useI18n().lang === "zh";
  const [excluding, setExcluding] = useState<Issue>();
  const [reason, setReason] = useState("");
  const [expand, setExpand] = useState(false);
  const t = d.template_snapshot;
  if (!t || !hasResult(d)) return null;
  const issues = d.issues.filter(
    (i) => !i.resolution && i.severity !== "info" && !isExcluded(d, i.row_id ?? null, i.key),
  );
  const count = d.coverage.count_status === "unknown" && d.structure !== "single";
  if (!count && !issues.length && !d.coverage.exclusions.length) return null;
  const fields = [...t.schema, ...t.row_schema];
  const title = (i: Issue) => {
    const row = i.row_id ? d.rows.find((r) => r.row_id === i.row_id) : null;
    const field = fields.find((f) => f.key === i.key);
    return [
      i.page ? "P" + i.page : "",
      row ? "#" + row.order : "",
      zh ? field?.label : (field?.label_en ?? field?.label),
      explain(i.code, zh),
      i.difference,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <div className="issues-panel">
      {issues.slice(0, expand ? issues.length : 2).map((i) => {
        const key = i.key ?? (i.row_id ? t.row_schema[0]?.key : t.schema[0]?.key);
        const box = i.bbox;
        const raw = box
          ? d.blocks
              .filter(
                (b) =>
                  b.page === i.page &&
                  b.bbox[0] < box[2] &&
                  box[0] < b.bbox[2] &&
                  b.bbox[1] < box[3] &&
                  box[1] < b.bbox[3],
              )
              .slice(0, 5)
              .map((b) => b.text)
              .join(" ")
              .slice(0, 120)
          : "";
        return (
          <div className="issue-item" key={i.issue_id}>
            <button
              type="button"
              className="issue-text"
              disabled={!key}
              onClick={() => select({ key, row_id: i.row_id ?? null })}
            >
              {title(i)}
            </button>
            {i.code === "ROW_CONFLICT" && i.row_id && (
              <>
                <button
                  className="inline-action"
                  onClick={() => change(d.doc_id, { type: "separate", row_id: i.row_id! })}
                >
                  {zh ? "独立成行" : "Separate"}
                </button>
                {d.rows[0]?.row_id !== i.row_id && (
                  <button
                    className="inline-action"
                    onClick={() => change(d.doc_id, { type: "join", row_id: i.row_id!, appendText: true })}
                  >
                    {zh ? "并入上一行" : "Join previous"}
                  </button>
                )}
              </>
            )}
            {i.severity === "block" && i.code !== "COUNT_UNKNOWN" && (
              <button
                className="inline-action"
                onClick={() => {
                  setExcluding(i);
                  setReason("");
                }}
              >
                {zh ? "排除…" : "Exclude…"}
              </button>
            )}
            {raw && (
              <details>
                <summary>{zh ? "原文读数" : "Raw text"}</summary>
                {raw}
              </details>
            )}
          </div>
        );
      })}
      {issues.length > 2 && (
        <button className="inline-action" onClick={() => setExpand(!expand)}>
          {expand
            ? zh
              ? "收起"
              : "Collapse"
            : zh
              ? "查看全部 " + issues.length + " 项"
              : "Show all " + issues.length}
        </button>
      )}
      {count && (
        <div className="issue-item">
          {zh
            ? "当前共 " + d.rows.length + " 行，请对照原文检查是否遗漏。"
            : "Check the " + d.rows.length + " rows against the source."}
          <button
            className="inline-action"
            disabled={!!d.coverage.missing_ranges.length || d.coverage.truncated}
            onClick={() => change(d.doc_id, { type: "confirmCount" })}
          >
            {zh ? "确认实际行数" : "Confirm count"}
          </button>
        </div>
      )}
      {!!d.coverage.exclusions.length && (
        <details>
          <summary>
            {zh
              ? "已排除 " + d.coverage.exclusions.length + " 项"
              : "Excluded " + d.coverage.exclusions.length}
          </summary>
          {d.coverage.exclusions.map((r, i) => (
            <p key={i}>
              P{r.page} {r.key} · {r.reason}
            </p>
          ))}
        </details>
      )}
      {excluding && (
        <ModalDialog
          open
          title={zh ? "从交付中排除" : "Exclude from delivery"}
          onClose={() => setExcluding(undefined)}
          footer={
            <div className="modal-foot-actions">
              <button className="btn" onClick={() => setExcluding(undefined)}>
                {zh ? "取消" : "Cancel"}
              </button>
              <button
                className="btn btn-primary"
                disabled={!reason.trim()}
                onClick={() => {
                  if (change(d.doc_id, { type: "exclude", issue_id: excluding.issue_id, reason }))
                    setExcluding(undefined);
                }}
              >
                {zh ? "确认排除" : "Exclude"}
              </button>
            </div>
          }
        >
          <div className="region-form">
            <p>{title(excluding)}</p>
            <p>
              {zh
                ? "保留工作区中的原值。导出时跳过该行或留空对应单元格，记录排除原因。"
                : "Keep the value here. Delivery skips the row or leaves the cell blank and records the reason."}
            </p>
            <label>
              {zh ? "排除原因" : "Reason"}
              <input
                className="field-input"
                value={reason}
                maxLength={150}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
