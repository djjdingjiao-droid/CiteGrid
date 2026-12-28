import { formatFieldValue } from "../fieldUtils";
import { useI18n } from "../i18n";
import { confirmed } from "../resultReducer";
import type { Citation, FieldResult } from "../types";

const explanations: Record<string, [string, string]> = {
  COLUMN_CONFLICT: [
    "无法安全分列，请核对原图并手填或重新划列",
    "Unclear column boundary. Check the image and correct the value or dividers",
  ],
  ROW_CONFLICT: [
    "无法确定是否为续行，请拆分、合并或确认独立记录",
    "Check whether these lines form one record",
  ],
  LARGE_GAP: ["行间距异常，请核对是否漏行", "Large gap. Check for missing rows"],
  SUM_UNVERIFIED: ["明细不完整，暂时无法核对合计", "Incomplete details. Total cannot be checked"],
  SUM_MISMATCH: ["合计与明细有差额", "Total differs from the sum of details"],
  OCR_LOW_CONFIDENCE: ["文字识别分数低，请对照原图", "Low OCR score. Check the image"],
  OCR_SCORE_UNKNOWN: ["部分文字没有识别分数", "OCR score missing for some text"],
  MODEL_DISAGREEMENT: [
    "模型与独立读取的原文不一致，请核对",
    "Model and source readings differ. Check the original",
  ],
  INVALID_MODEL_VALUE: ["模型返回的值不符合字段类型", "Model output does not match the field type"],
  MODEL_SCORE_UNKNOWN: ["模型未返回有效分数", "Model score unavailable"],
  INVALID_CITATION: ["模型的引用不在本次可用原文范围内", "Model citation falls outside the source range"],
  DUPLICATE_ROW: ["模型多次返回同一行，请核对记录", "Model returned the same row more than once"],
  PRIOR_CONFIRMATION: [
    "之前已确认，说明变更后仍保留原值",
    "Previous confirmation kept this value. Review the changed definition",
  ],
  MODEL_LOW_CONFIDENCE: ["模型对字段归属把握较低", "Low model score for this field"],
  REQUIRED_MISSING: ["必填值缺失，请补录或确认缺失", "Required value missing. Fill or confirm absence"],
  EVIDENCE_MISSING: ["无原文依据", "No source evidence"],
  EVIDENCE_UNVERIFIED: ["无法自动验证，请对照原文", "Unable to verify automatically. Check the source"],
  EVIDENCE_MISMATCH: ["与原文不符", "Source mismatch"],
  EVIDENCE_PARTIAL: ["仅与部分原文匹配", "Partial source match"],
  DATETIME_NORMALIZED: ["日期与时间已分开，请对照原文", "Date and time separated. Check the source"],
  INVALID_DATE: ["日期不完整或无效", "Incomplete or invalid date"],
  INVALID_NUMBER: ["无法确定唯一数值", "No unambiguous number"],
  SCHEMA_CHANGED: ["字段含义已变化，需重新检查", "Definition changed. Check again"],
  SOURCE_CHANGED: ["出处已失效，请重新指定或手动核对", "Source changed. Relink or verify the value manually"],
  REGION_MISSING: ["缺少取值区域，请指定出处", "Missing region. Select the source"],
  LAYOUT_MISMATCH: ["版式或表头不符", "Layout or header mismatch"],
  BOUNDARY_CONFLICT: ["选区可能截断记录", "The selection may cut through a row"],
  PARTIAL_COVERAGE: ["有范围未处理", "Incomplete coverage"],
  BLOCKED: ["请核对原图并修正", "Check and correct against the image"],
  COUNT_UNKNOWN: ["行数待核实", "Row count uncertain"],
  MODEL_TRUNCATED: ["模型输出被截断", "Truncated model output"],
  LONG_TEXT_UNVERIFIED: ["长文本无法自动核实，请核对原文", "Long text requires a manual source check"],
  OPTIONAL_EMPTY: ["可选值为空", "Optional field empty"],
  NATIVE_TEXT: ["原生文字", "Native text"],
  MANUAL_SOURCE: ["手动指定位置", "Manually selected area"],
};
export const explain = (code: string, zh: boolean) => explanations[code]?.[zh ? 0 : 1] ?? code;
export const percent = (value: number) =>
  value > 0.9999 && value < 1 ? ">99.99%" : Number((value * 100).toFixed(2)) + "%";
export function sourceKind(ref: Citation, zh: boolean) {
  return ref.source === "remote_ocr"
    ? zh
      ? "外部 OCR"
      : "External OCR"
    : ref.source === "local_ocr"
      ? zh
        ? "本地 OCR"
        : "Local OCR"
      : ref.source === "manual_region"
        ? explain("MANUAL_SOURCE", zh)
        : explain("NATIVE_TEXT", zh);
}
export function EvidenceDetails({ cell, onSource }: { cell: FieldResult; onSource?: (i: number) => void }) {
  const zh = useI18n().lang === "zh";
  const refs = cell.citations;
  const unknown = zh ? "未知" : "Unknown";
  const score = cell.model_confidence;
  const ocr = refs.filter((r) => r.source === "local_ocr" || r.source === "remote_ocr");
  const kinds = [...new Set(refs.map((r) => sourceKind(r, zh)))];
  const status = cell.evidence_status ?? (refs.length ? "unverified" : "missing");
  const explanation =
    status === "matched" ? (zh ? "匹配" : "Matched") : explain("EVIDENCE_" + status.toUpperCase(), zh);
  return (
    <details className="evidence-details" onClick={(e) => e.stopPropagation()}>
      <summary>
        {zh ? "依据与校验" : "Evidence"}
        {confirmed(cell) && (zh ? " · 已确认" : " · Confirmed")}
      </summary>
      <dl>
        <dt>{zh ? "文字识别" : "Reading"}</dt>
        <dd>
          {kinds.join(" / ") || (zh ? "无文字依据" : "No source text")}
          {ocr.length > 0 &&
            " · " +
              (cell.ocr_confidence == null
                ? unknown
                : (ocr.length > 1 ? (zh ? "最低 " : "Min ") : "") + percent(cell.ocr_confidence))}
        </dd>
        <dt>{zh ? "模型提取" : "Model"}</dt>
        <dd>
          {score != null
            ? percent(score)
            : cell.origin === "smart"
              ? unknown
              : zh
                ? "未使用模型"
                : "No model used"}
        </dd>
        <dt>{zh ? "原文校验" : "Source check"}</dt>
        <dd>{explanation}</dd>
        {cell.original_model_confidence != null && (cell.edited || cell.source_edited) && (
          <>
            <dt>{zh ? "原模型读数" : "Original"}</dt>
            <dd>
              {formatFieldValue(cell.original_value) || "—"} · {percent(cell.original_model_confidence)}
            </dd>
          </>
        )}
      </dl>
      {!!cell.issues?.length && <p>{cell.issues.map((k) => explain(k, zh)).join(zh ? "。" : ". ")}</p>}
      {refs.length > 0 && (
        <ol>
          {refs.map((r, i) => (
            <li key={i}>
              <button
                className="inline-action"
                type="button"
                disabled={!onSource}
                onClick={() => onSource?.(i)}
              >
                P{r.page} · {sourceKind(r, zh)}
                {r.source?.includes("ocr")
                  ? " " + (r.ocr_confidence == null ? unknown : percent(r.ocr_confidence))
                  : ""}
              </button>
              <span>{r.text}</span>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}
