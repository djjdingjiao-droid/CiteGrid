import { assertLegacyDocs } from "./legacySession.ts";
import type { DocState, ExportFormat, ExportRequest, Lang, SchemaField } from "./types";

function buildExportRequestPayload(
  docs: DocState[],
  schema: SchemaField[],
  opts: { format: ExportFormat; lang: Lang; includeCitations: boolean; verifiedOnly: boolean },
): ExportRequest {
  assertLegacyDocs(docs);
  const cleanSchema = schema.map(({ key, label, type, desc }) => ({ key, label, type, desc }));
  return {
    format: opts.format,
    lang: opts.lang,
    include_citations: opts.includeCitations,
    verified_only: opts.verifiedOnly,
    schema: cleanSchema,
    documents: docs.map((d) => ({
      doc_id: d.doc_id,
      filename: d.filename,
      verified: d.verified,
      fields: d.fields,
    })),
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 格式化 CSV 单元格并正确转义引号/换行/逗号。 */
function escapeCsvCell(raw: string): string {
  if (/[",\r\n]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

function formatTabularValue(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (Array.isArray(val)) return val.join("; ");
  return String(val);
}

function formatCitationPages(citations: { page: number }[]): string {
  if (!citations.length) return "";
  const pages = Array.from(new Set(citations.map((c) => c.page))).sort((a, b) => a - b);
  return pages.map((p) => `P${p}`).join(";");
}

/**
 * 浏览器端离线导出（仅供 `VITE_DEMO_MODE=true` 使用）。
 * 表头、UTF-8 BOM、List 拼接与 JSON 结构严格对齐 `backend/citegrid/exporter.py`。
 */
export function exportClientSide(
  docs: DocState[],
  schema: SchemaField[],
  opts: { format: "csv" | "json"; lang: Lang; includeCitations: boolean; verifiedOnly: boolean },
): { filename: string; count: number } {
  assertLegacyDocs(docs);
  const filtered = opts.verifiedOnly ? docs.filter((d) => d.verified) : docs;

  if (opts.format === "json") {
    const payload = filtered.map((doc) => {
      const fieldsOut: Record<string, unknown> = {};
      for (const sf of schema) {
        const fr = doc.fields[sf.key];
        const rawValue = fr ? fr.value : null;
        if (opts.includeCitations) {
          fieldsOut[sf.key] = {
            value: rawValue,
            confidence: fr ? Number(fr.confidence.toFixed(4)) : 0,
            edited: fr ? fr.edited : false,
            needs_review: fr ? fr.needs_review : false,
            citations: (fr?.citations ?? []).map((c) => ({
              page: c.page,
              block_id: c.block_id,
              bbox: [...c.bbox],
            })),
          };
        } else {
          fieldsOut[sf.key] = { value: rawValue };
        }
      }
      return {
        doc_id: doc.doc_id,
        filename: doc.filename,
        verified: doc.verified,
        fields: fieldsOut,
      };
    });
    const filename = "citegrid_export.json";
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
    triggerBlobDownload(blob, filename);
    return { filename, count: filtered.length };
  }

  // CSV with UTF-8 BOM
  const filenameCol = opts.lang === "en" ? "Filename" : "文件名";
  const sourceSuffix = opts.lang === "en" ? "Source" : "出处";
  const confSuffix = opts.lang === "en" ? "Confidence" : "置信度";

  const headers: string[] = [filenameCol];
  for (const sf of schema) {
    headers.push(sf.label);
    if (opts.includeCitations) {
      headers.push(`${sf.label}_${sourceSuffix}`);
      headers.push(`${sf.label}_${confSuffix}`);
    }
  }

  const lines: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const doc of filtered) {
    const row: string[] = [doc.filename];
    for (const sf of schema) {
      const fr = doc.fields[sf.key];
      row.push(formatTabularValue(fr?.value));
      if (opts.includeCitations) {
        if (!fr) {
          row.push("", "");
        } else {
          row.push(formatCitationPages(fr.citations));
          row.push(String(Number(fr.confidence.toFixed(4))));
        }
      }
    }
    lines.push(row.map(escapeCsvCell).join(","));
  }

  const filename = "citegrid_export.csv";
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  triggerBlobDownload(blob, filename);
  return { filename, count: filtered.length };
}

export { buildExportRequestPayload, triggerBlobDownload };
