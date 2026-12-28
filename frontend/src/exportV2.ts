import { blockers, canExport, isExcluded, confirmed, reviewCount, uid } from "./resultReducer.ts";
import { templateDefinition } from "./templateV2.ts";
import type { ExportFormat, Lang, SchemaField } from "./types";
import type { Cell, Row, Snapshot } from "./typesV2";

export interface ExportOptions {
  format: ExportFormat;
  lang: Lang;
  includeCitations: boolean;
  verifiedOnly: boolean;
  allowPartial: boolean;
  maxRows?: number;
}

function projectCell(c: Cell) {
  const {
    value,
    state,
    origin,
    citations,
    model_confidence,
    ocr_confidence,
    evidence_status,
    issues,
    edited,
    source_edited,
    cell_revision,
    evidence_revision,
    schema_fingerprint,
    confirmed_revision,
    needs_review,
  } = c;
  return {
    value,
    state,
    origin,
    citations,
    model_confidence,
    ocr_confidence,
    evidence_status,
    issues,
    edited,
    source_edited,
    cell_revision,
    evidence_revision,
    schema_fingerprint,
    confirmed_revision,
    needs_review,
  };
}

export function preflight(input: Snapshot[], opts: ExportOptions) {
  const selected = input.filter((d) => !opts.verifiedOnly || d.verified);
  const docs = selected.filter(canExport).sort((a, b) => a.queue_order - b.queue_order);
  const template = docs[0]?.template_snapshot;
  const binding = docs[0]?.binding;
  if (
    docs.some(
      (d) =>
        d.binding.template_id !== binding.template_id ||
        d.binding.template_revision !== binding.template_revision ||
        d.structure !== template?.structure ||
        JSON.stringify(d.template_snapshot) !== JSON.stringify(template),
    )
  )
    throw new Error("MIXED_TEMPLATES");
  let rowCount = 0,
    review = 0,
    deliverable = 0,
    expanded = 0;
  const partial_ack = [],
    gaps = [],
    empty: string[] = [],
    exclusions = [];
  for (const d of docs) {
    const blocked = blockers(d);
    if (blocked.length) {
      partial_ack.push({
        doc_id: d.doc_id,
        result_revision: d.result_revision,
        issue_ids: [...new Set(blocked.map((i) => i.issue_id))].sort(),
      });
      gaps.push({ name: d.filename, blocked, ranges: d.coverage.missing_ranges });
    }
    if (d.coverage.exclusions.length) exclusions.push({ name: d.filename, ranges: d.coverage.exclusions });
    if (!blocked.length && d.structure !== "single" && !d.rows.length) empty.push(d.filename);
    review += reviewCount(d);
    const excluded = new Set(
      blocked.filter((i) => i.row_id && (!i.key || i.code === "ROW_CONFLICT")).map((i) => i.row_id),
    );
    if (
      (opts.verifiedOnly && blocked.length) ||
      blocked.some((i) => i.code === "LAYOUT_MISMATCH" && !i.row_id && !i.key) ||
      (d.coverage.requested_pages.length && !d.coverage.completed_pages.length)
    )
      continue;
    const rows =
      d.structure === "single"
        ? 1
        : d.rows.filter((r) => !excluded.has(r.row_id) && !isExcluded(d, r.row_id)).length;
    if (d.structure === "records" && !rows && blocked.length) continue;
    rowCount += rows;
    expanded += d.structure === "master_detail" ? Math.max(1, rows) : rows;
    deliverable++;
  }
  const skipped = selected.filter((d) => !canExport(d)).map((d) => d.filename);
  const combined = template?.structure === "master_detail" && opts.format === "csv";
  const multiplier = opts.includeCitations ? 6 : 1;
  const main = template?.schema.length ?? 0,
    detail = template?.row_schema.length ?? 0;
  // JSON has typed fields. Excel may have two different sheet widths.
  const sheetColumns =
    !template || opts.format === "json"
      ? []
      : combined
        ? [(main + detail) * multiplier + 4]
        : template.structure === "single"
          ? [main * multiplier + 1]
          : template.structure === "records"
            ? [detail * multiplier + 3]
            : [main * multiplier + 2, detail * multiplier + 3];
  const columns = opts.format === "json" ? main + detail : Math.max(0, ...sheetColumns);
  const maxRows = opts.maxRows ?? 100_000;
  const tooLarge = expanded > maxRows || (columns > 16_384 && opts.format !== "json");
  const valid =
    !tooLarge &&
    !!template &&
    deliverable > 0 &&
    !(template.structure === "records" && !rowCount && opts.format !== "json");
  return {
    template,
    docs,
    deliverable,
    rowCount,
    review,
    empty,
    skipped,
    partial_ack,
    gaps,
    exclusions,
    valid,
    columns,
    sheetColumns,
    tooLarge,
    maxRows,
  };
}

export function exportPayload(input: Snapshot[], opts: ExportOptions) {
  const { template, docs, partial_ack, valid, tooLarge } = preflight(input, opts);
  if (tooLarge) throw new Error("EXPORT_LIMIT_EXCEEDED");
  if (!template || !valid) throw new Error("NOTHING_TO_EXPORT");
  if (partial_ack.length && !opts.allowPartial) throw new Error("PARTIAL_EXPORT_REQUIRES_CONFIRMATION");
  const cells = (fields: Record<string, Cell>) =>
    Object.fromEntries(Object.entries(fields).map(([k, c]) => [k, projectCell(c)]));
  return {
    request_id: uid("export"),
    format: opts.format,
    lang: opts.lang,
    include_citations: opts.includeCitations,
    verified_only: opts.verifiedOnly,
    allow_partial: opts.allowPartial,
    partial_ack,
    template: templateDefinition(template),
    documents: docs.map((d) => ({
      doc_id: d.doc_id,
      filename: d.filename,
      verified: d.verified,
      result_revision: d.result_revision,
      run_state: d.run_state,
      structure: d.structure,
      coverage: d.coverage,
      issues: d.issues,
      fields: cells(d.fields),
      rows: d.rows.map((r) => ({ row_id: r.row_id, order: r.order, fields: cells(r.fields) })),
    })),
  };
}

function csv(value: unknown) {
  const s = Array.isArray(value) ? value.join("; ") : String(value ?? "");
  return /[,"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Static demo and emergency offline export use the same exclusion rules as the server. */
export function localExport(input: Snapshot[], opts: ExportOptions) {
  const { template: t, docs, partial_ack, valid, tooLarge } = preflight(input, opts);
  if (tooLarge) throw new Error("EXPORT_LIMIT_EXCEEDED");
  if (opts.format === "xlsx" || !t || !valid) throw new Error("NOTHING_TO_EXPORT");
  if (partial_ack.length && !opts.allowPartial) throw new Error("PARTIAL_EXPORT_REQUIRES_CONFIRMATION");
  const single = t.structure === "single",
    master = t.structure === "master_detail";
  const head = single
    ? [opts.lang === "en" ? "Filename" : "文件名"]
    : ["filename", "doc_id", "row_id", ...(master ? ["row_kind"] : [])];
  const reserved = new Set(head);
  const suffixes = !opts.includeCitations
    ? [""]
    : opts.lang === "en"
      ? ["", "_pages", "_source", "_ocr", "_model", "_review"]
      : ["", "_页", "_来源", "_OCR", "_模型", "_复核"];
  const labels = (fields: SchemaField[], prefix: string) => {
    const names = fields.map(
      (f) => (master ? prefix : "") + (opts.lang === "en" ? f.label_en || f.label : f.label),
    );
    return names.flatMap((v, i) => {
      let name = v;
      const conflicts = () => suffixes.some((s) => reserved.has(name + s));
      if (names.indexOf(v) !== names.lastIndexOf(v) || conflicts()) {
        const base = v + " (" + fields[i].key + ")";
        name = base;
        for (let n = 2; conflicts(); n++) name = base + " " + n;
      }
      const cols = suffixes.map((s) => name + s);
      cols.forEach((c) => reserved.add(c));
      return cols;
    });
  };
  const lines = [
    [...head, ...labels(t.schema, "main."), ...labels(t.row_schema, "detail.")].map(csv).join(","),
  ];
  const documents = [];
  for (const d of docs) {
    const blocked = blockers(d);
    if (
      (opts.verifiedOnly && blocked.length) ||
      blocked.some((i) => i.code === "LAYOUT_MISMATCH" && !i.row_id && !i.key) ||
      (d.coverage.requested_pages.length && !d.coverage.completed_pages.length)
    )
      continue;
    const rows = d.rows.filter(
      (r) =>
        !isExcluded(d, r.row_id) &&
        !blocked.some((i) => i.row_id === r.row_id && (!i.key || i.code === "ROW_CONFLICT")),
    );
    if (t.structure === "records" && !rows.length && blocked.length) continue;
    const read = (row: Row | null, f: SchemaField): Cell | undefined =>
      isExcluded(d, row?.row_id ?? null, f.key) ||
      blocked.some((i) => (i.row_id ?? null) === (row?.row_id ?? null) && i.key === f.key)
        ? undefined
        : (row ?? d).fields[f.key];
    const fields = (defs: SchemaField[], r: Row | null) =>
      Object.fromEntries(
        defs.map((f) => {
          const c = read(r, f);
          return [
            f.key,
            c && opts.includeCitations
              ? {
                  value: c.value,
                  edited: c.edited,
                  source_edited: c.source_edited,
                  origin: c.origin,
                  state: c.state,
                  citations: c.citations.map((ref) =>
                    Object.fromEntries(
                      Object.entries(ref).filter(([key, val]) => val != null || key === "block_id"),
                    ),
                  ),
                  model_confidence: c.model_confidence,
                  ocr_confidence: c.ocr_confidence,
                  evidence_status: c.evidence_status,
                  confirmed: confirmed(c),
                  needs_review: c.needs_review,
                }
              : { value: c?.value ?? null },
          ];
        }),
      );
    if (opts.format === "json") {
      documents.push({
        doc_id: d.doc_id,
        filename: d.filename,
        verified: d.verified && !blocked.length,
        fields: fields(t.schema, null),
        rows: rows.map((r) => ({ row_id: r.row_id, order: r.order, fields: fields(t.row_schema, r) })),
        ...(blocked.length ? { partial: true } : {}),
      });
      continue;
    }
    for (const r of rows.length ? rows : single || master ? [null] : []) {
      const values: unknown[] = single ? [d.filename] : [d.filename, d.doc_id, r?.row_id];
      if (master) values.push(r ? "detail" : blocked.length ? "partial" : "empty");
      for (const f of [...t.schema, ...t.row_schema]) {
        const c = t.schema.includes(f) ? read(null, f) : r ? read(r, f) : undefined;
        values.push(c?.value);
        if (opts.includeCitations) {
          if (!c) values.push(null, null, null, null, null);
          else
            values.push(
              [...new Set(c.citations.map((v) => v.page))]
                .sort((a, b) => a - b)
                .map((p) => "P" + p)
                .join(";"),
              [...new Set(c.citations.map((v) => v.source))].sort().join(";"),
              c.ocr_confidence,
              c.model_confidence,
              confirmed(c) ? "confirmed" : c.needs_review ? "review" : c.evidence_status,
            );
        }
      }
      lines.push(values.map(csv).join(","));
    }
  }
  if (opts.format === "csv" ? lines.length < 2 : !documents.length) throw new Error("NOTHING_TO_EXPORT");
  return opts.format === "csv"
    ? "\ufeff" + lines.join("\r\n") + "\r\n"
    : JSON.stringify({ version: 2, structure: t.structure, documents }, null, 2);
}
