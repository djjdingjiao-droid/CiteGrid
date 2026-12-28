import { useMemo, useState } from "react";
import { exportDocuments } from "../api";
import { IS_DEMO_MODE } from "../config";
import { exportPayload, localExport, preflight } from "../exportV2";
import { triggerBlobDownload } from "../exportUtils";
import { enCount, useI18n } from "../i18n";
import type { ExportFormat } from "../types";
import type { Snapshot } from "../typesV2";
import { Icon } from "./Icon";
import { ModalDialog } from "./ModalDialog";

interface Props {
  docs: Snapshot[];
  offline?: boolean;
  onLocal?: () => void;
  onClose: () => void;
  onNotify: (msg: string) => void;
  checked?: string[];
  maxRows?: number;
}
export function ResultExportModal({
  docs,
  offline,
  onLocal,
  onClose,
  onNotify,
  checked = [],
  maxRows,
}: Props) {
  const { lang, t, err } = useI18n(),
    zh = lang === "zh";
  const local = IS_DEMO_MODE || offline;
  const [format, setFormat] = useState<ExportFormat>(local ? "json" : "xlsx");
  const [includeCitations, setInclude] = useState(true);
  const [verifiedOnly, setVerified] = useState(false);
  const [useChecked, setChecked] = useState(checked.length > 0);
  const [omitOriginals, setOmit] = useState(false);
  const [ack, setAck] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const available = docs.filter(
    (d) => (!useChecked || checked.includes(d.doc_id)) && (!verifiedOnly || d.verified),
  );
  const originals = new Set(available.flatMap((d) => d.source_doc_ids ?? []));
  const duplicate = available.some((d) => originals.has(d.doc_id));
  const input = available.filter((d) => !omitOriginals || !originals.has(d.doc_id));
  const opts = { maxRows, lang, format, includeCitations, verifiedOnly, allowPartial: false };
  const check = useMemo(() => {
    try {
      return preflight(input, opts);
    } catch {
      return null;
    }
  }, [docs, format, includeCitations, verifiedOnly, lang, useChecked, omitOriginals, checked, maxRows]);
  const token = JSON.stringify([
    input.map((d) => [d.doc_id, d.result_revision]),
    check?.partial_ack,
    format,
    includeCitations,
  ]);
  const partial = !!check?.gaps.length;
  const disabled = busy || !check?.valid || (partial && ack !== token);
  const template = check?.template;
  const label = template && (zh ? template.name : template.name_en);
  function summary(info: ReturnType<typeof preflight>) {
    const { docs, deliverable, rowCount, columns, sheetColumns, review, gaps, skipped } = info;
    const available = deliverable === docs.length ? String(deliverable) : deliverable + "/" + docs.length;
    const missing = gaps.length + skipped.length;
    const width =
      format === "json"
        ? zh
          ? columns + " 个字段"
          : enCount(columns, "field")
        : sheetColumns.length === 2
          ? zh
            ? "主表 " + sheetColumns[0] + " 列，明细 " + sheetColumns[1] + " 列"
            : "Main " + enCount(sheetColumns[0], "column") + ", Details " + enCount(sheetColumns[1], "column")
          : zh
            ? columns + " 列"
            : enCount(columns, "column");
    return (
      zh
        ? [available + " 份文档", rowCount + " 行", width, "待复核 " + review, "未完成 " + missing]
        : [
            available + (docs.length === 1 ? " document" : " documents"),
            enCount(rowCount, "row"),
            width,
            review + " to review",
            missing + " incomplete",
          ]
    ).join(" · ");
  }
  async function download() {
    if (disabled || !check) return;
    setBusy(true);
    setError("");
    try {
      const options = { ...opts, allowPartial: ack === token };
      const { blob, filename } = local
        ? {
            blob: new Blob([localExport(input, options)], {
              type: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
            }),
            filename: "citegrid_export." + format,
          }
        : await exportDocuments(exportPayload(input, options));
      triggerBlobDownload(blob, filename);
      onNotify(t("export.done", { count: check.deliverable, filename }));
      if (!partial && !check.exclusions.length) onClose();
      else
        setError(
          zh ? "文件已生成，以下范围未包含在交付中。" : "File created. The ranges below were excluded.",
        );
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError(
        code === "EXPORT_LIMIT_EXCEEDED"
          ? zh
            ? "超过导出限制。请分批或关闭出处。若 Excel 单格超过 32767 字符，请改用 CSV 或 JSON。"
            : "Split the export or omit citations. For Excel cells longer than 32,767 characters, use CSV or JSON."
          : code === "NOTHING_TO_EXPORT"
            ? t("export.empty")
            : err(code, (e as Error).message),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModalDialog
      open
      title={t("export.title")}
      onClose={onClose}
      footer={
        <>
          <span className="modal-foot-note">{label}</span>
          <div className="modal-foot-actions">
            <button className="btn" onClick={onClose}>
              {t("modal.cancel")}
            </button>
            <button className="btn btn-primary" disabled={disabled} onClick={() => void download()}>
              {busy ? t("export.running") : t("export.confirm")}
            </button>
          </div>
        </>
      }
    >
      <div className="export-grid">
        {(["xlsx", "csv", "json"] as const).map((f) => (
          <button
            key={f}
            type="button"
            className={"export-card" + (format === f ? " active" : "")}
            aria-pressed={format === f}
            onClick={() => {
              if (f === "xlsx" && local) onLocal?.();
              else setFormat(f);
              setError("");
            }}
            disabled={f === "xlsx" && local && !onLocal}
          >
            <strong>
              <Icon name={f === "xlsx" ? "table" : f === "csv" ? "file" : "code"} />{" "}
              {f === "xlsx" ? "Excel" : f.toUpperCase()}
            </strong>
            <span>
              {f === "xlsx" && local
                ? t("export.xlsxDemoHint")
                : f === "json"
                  ? zh
                    ? "保留数据结构"
                    : "Structured results"
                  : f === "csv"
                    ? "UTF-8 BOM"
                    : template?.structure === "master_detail"
                      ? zh
                        ? "主表和明细"
                        : "Main + Details"
                      : t("export.xlsxDesc")}
            </span>
          </button>
        ))}
      </div>
      <div className="export-options">
        <label className="check-row">
          <input type="checkbox" checked={includeCitations} onChange={(e) => setInclude(e.target.checked)} />
          {t("export.includeCitations")}
        </label>
        <label className="check-row">
          <input type="checkbox" checked={verifiedOnly} onChange={(e) => setVerified(e.target.checked)} />
          {t("export.verifiedOnly")}
        </label>
        {!!checked.length && (
          <label className="check-row">
            <input type="checkbox" checked={useChecked} onChange={(e) => setChecked(e.target.checked)} />
            {zh ? "仅当前模板中勾选的文档" : "Checked documents in this template"}
          </label>
        )}
        {duplicate && (
          <label className="check-row">
            <input type="checkbox" checked={omitOriginals} onChange={(e) => setOmit(e.target.checked)} />
            {zh ? "包含合并件，排除重复原件" : "Merged document selected. Exclude original files"}
          </label>
        )}
      </div>
      {!check ? (
        <p role="alert">
          {zh
            ? "模板版本不同，请分开勾选导出。"
            : "Template versions differ. Export each version separately."}
        </p>
      ) : (
        <div className="export-summary">
          {template && (
            <strong>
              {label} ·{" "}
              {template.structure === "single"
                ? zh
                  ? "一份一行"
                  : "One per document"
                : template.structure === "records"
                  ? zh
                    ? "每条一行"
                    : "Records"
                  : zh
                    ? "基本信息和明细"
                    : "Main and details"}
            </strong>
          )}
          <p>{summary(check)}</p>
          {check.tooLarge ? (
            <p role="alert">
              {zh
                ? "超过导出上限（" + check.maxRows + " 行或 16384 列），请拆分文档或取消出处。"
                : "Over the export limit (" +
                  check.maxRows +
                  " rows or 16384 columns). Split the selection or omit citations."}
            </p>
          ) : (
            !check.valid && (
              <p>
                {useChecked && !input.length && !verifiedOnly
                  ? zh
                    ? "当前模板中没有勾选的文档。"
                    : "None of the checked files use this template."
                  : t("export.empty")}
              </p>
            )
          )}
          {!!check.empty.length && (
            <p>
              {zh ? "零行文档 " : "Zero rows "}
              {check.empty.join(" · ")}
            </p>
          )}
          {!!check.skipped.length && (
            <p>
              {zh ? "未处理 " : "Not processed "}
              {check.skipped.join(" · ")}
            </p>
          )}
          {check.exclusions.map((g, i) => (
            <p key={i}>
              {g.name} · {zh ? "已排除" : "Excluded"}{" "}
              {g.ranges.map((r) => "P" + r.page + " " + r.reason).join(", ")}
            </p>
          ))}
          {check.gaps.map((g, i) => (
            <p key={i}>
              {g.name} ·{" "}
              {[
                ...g.blocked.map((b) =>
                  [b.page ? "P" + b.page : "", b.row_id, b.key, b.code].filter(Boolean).join(" "),
                ),
                ...g.ranges.map((r) => "P" + r.page + " " + r.reason),
              ].join(", ")}
            </p>
          ))}
          {partial && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={ack === token}
                onChange={(e) => setAck(e.target.checked ? token : "")}
              />
              {zh
                ? "确认只导出可用部分，未决格留空，未确定的行排除。"
                : "Export available results only. Omit uncertain rows and leave blocked cells blank."}
            </label>
          )}
        </div>
      )}
      {format === "csv" && (
        <div className="tip-banner">
          {zh ? "编号与公式样式内容请按文本导入。" : "Import IDs and formula-like values as text. "}
          {template?.structure === "master_detail" &&
            (zh
              ? "每行重复基本信息，请勿重复累加主表金额。"
              : "Main amounts repeat. Count them only once per document.")}
        </div>
      )}
      {error && <p role="status">{error}</p>}
    </ModalDialog>
  );
}
