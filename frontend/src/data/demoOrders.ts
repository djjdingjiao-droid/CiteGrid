/** Offline exercise over annotated print positions. No service, synthetic confidence or mock API. */
import { parseFieldInput } from "../fieldUtils.ts";
import { attachResult, coverageFor, makeResult } from "../resultReducer.ts";
import { bounds, checkPick, mid, pickText, type SelectionDraft } from "../selection.ts";
import { gridFromHint, type Grid } from "../tableDraft.ts";
import { templateDefinition } from "../templateV2.ts";
import type { Block, Citation, Lang } from "../types";
import type { Candidate, CandidateFields } from "../rowAlignment";
import type { ResultDoc, Template } from "../typesV2";
import type { DemoBundle } from "./demoData";
import { sample } from "./orderSample.ts";

const docId = "demo_order_list";
const preset = sample.template;
const table = preset.regions!.find((r) => r.kind === "table")!;
const boxes = sample.cells.flatMap((row, i) =>
  row.flatMap((item, j) =>
    item
      ? [
          {
            ...item,
            block_id: "demo-" + i + "-" + j,
            page: 1,
            text_revision: 1,
            source: "manual_region" as const,
            column: j,
            line: i,
          },
        ]
      : [],
  ),
);
const reference = ({ block_id, text, bbox }: Block): Citation => ({
  block_id,
  text,
  bbox,
  page: 1,
  text_revision: 1,
  source: "manual_region",
});
const index = new Map(boxes.map((b) => [b.block_id, b]));

function selected(doc: ResultDoc, p: SelectionDraft) {
  checkPick(doc, p);
  if (doc.doc_id !== docId || p.page !== 1) throw new Error("NO_TEXT_LAYER");
  const picked = pickText(doc.blocks, 1, p.box, p.ids);
  if (picked.partial) throw new Error("COLUMN_CONFLICT");
  const lines = picked.lines.map((line) => line.map((c) => index.get(c.block_id!)!));
  if (!lines.length || lines.some((row) => row.some((cell) => !cell))) throw new Error("NO_TEXT_LAYER");
  return lines;
}

export function demoGrid(doc: ResultDoc, p: SelectionDraft, lang: Lang, header?: number): Grid {
  const lines = selected(doc, p);
  const start = header ?? (lines[0][0].line === 0 ? 0 : -1);
  const cols = Array.from(new Set(lines.flat().map((b) => b.column))).sort((a, b) => a - b);
  const columns = cols.map((j, i) => {
    const f = preset.row_schema![j];
    const name = lines[start]?.find((item) => item.column === j);
    const col = table.columns[j];
    return {
      left: i === 0 ? p.box[0] : col.x[0],
      right: i === cols.length - 1 ? p.box[2] : col.x[1],
      center: name ? mid(name.bbox)[0] : col.header_center!,
      title: name?.text ?? "",
      type: f.type,
    };
  });
  const bands = lines.map((row) => ({
    text: row.map((b) => b.text).join(" "),
    bbox: bounds(row.map((b) => b.bbox)),
  }));
  const g = gridFromHint(
    {
      structure: "records",
      reason: "sample",
      columns,
      bands,
      header_index: start,
      needs_confirmation: false,
      estimated_rows: lines.length - start - 1,
      line_height: table.line_height,
    },
    p.box,
    1,
    sample.width,
    sample.height,
    lang,
  );
  g.columns = g.columns.map((c, i) => {
    const f = preset.row_schema![cols[i]];
    return { ...c, label: lang === "en" ? f.label_en! : f.label, required: !!f.required };
  });
  return g;
}

function cellValues(refs: Citation[], t: Template, columns: { left: number; right: number }[]) {
  const fields: CandidateFields = {};
  for (const [i, f] of t.row_schema.entries()) {
    const { left, right } = columns[i];
    const cells = refs.filter(({ bbox }) => bbox[0] < right && bbox[2] > left);
    if (cells.length > 1 || cells.some(({ bbox }) => bbox[0] < left || bbox[2] > right))
      throw new Error("COLUMN_CONFLICT");
    const value = parseFieldInput(cells[0]?.text ?? "", f.type);
    if (f.type === "Number" && value != null && typeof value !== "number") throw new Error("INVALID_NUMBER");
    fields[f.key] = {
      value,
      citations: cells,
      state: value == null ? "not_found" : "present",
      origin: "fixed",
      evidence_status: cells.length ? "matched" : "missing",
      model_confidence: null,
      ocr_confidence: null,
    };
  }
  return fields;
}

/** Preview only the selected data and keep independent reference IDs even for equal amounts. */
export function demoTable(doc: ResultDoc, p: SelectionDraft, g: Grid, t: Template): Candidate {
  const lines = selected(doc, p);
  const cols = g.columns.filter((c) => c.include);
  const start = Math.max(g.startIndex, g.headerIndex + 1);
  const stop = (g.endIndex ?? lines.length - 1) + 1;
  if (start < 0 || start > stop || cols.length !== t.row_schema.length) throw new Error("INVALID_RANGE");
  const rows = lines.slice(start, stop).map((line, i) => {
    const fields = cellValues(line.map(reference), t, cols);
    const source_refs = Object.values(fields).flatMap((c) => c.citations ?? []);
    return {
      candidate_id: "sample-" + i,
      fields,
      source_refs,
      page: 1,
      bbox: bounds(line.map((b) => b.bbox)),
    };
  });
  return {
    doc_id: doc.doc_id,
    base_revision: doc.base_revision,
    template_revision: 1,
    method: "fixed",
    partial: false,
    fields: {},
    rows,
    coverage: coverageFor([1], rows.length, true),
    warnings: [],
    issues: [],
  };
}

export function ordersDemo() {
  const template = templateDefinition(preset);
  const columns = table.columns.map(({ x }) => ({ left: x[0], right: x[1] }));
  const rows = sample.cells.slice(1).map((_, i) => {
    const source_refs = boxes.filter((b) => b.line === i + 1).map(reference);
    return { row_id: "demo-row-" + (i + 1), fields: cellValues(source_refs, template, columns), source_refs };
  });
  const result = makeResult({
    session_id: "offline",
    doc_id: docId,
    filename: sample.file,
    template_snapshot: template,
    template_id: preset.id,
    base_revision: 1,
    text_revision_by_page: { 1: 1 },
    run_state: "complete",
    rows,
  });
  const doc = attachResult(
    {
      doc_id: docId,
      filename: sample.file,
      status: "extracted",
      kind: "image",
      sourceStatus: "ready",
      fields: {},
      verified: false,
      warnings: [],
      page_count: 1,
      blocks: boxes,
      pages: [
        {
          page: 1,
          width: sample.width,
          height: sample.height,
          unit: "px",
          text_revision: 1,
          status: "ready",
          source: "manual_region",
          preview: { kind: "tiles", tiles: [[0, 0, 1, 1]] },
        },
      ],
    },
    result,
  );
  return { doc, file: sample.file };
}

export function withOrders(bundle: DemoBundle): DemoBundle {
  const { doc, file } = ordersDemo();
  return {
    templates: [preset, ...bundle.templates],
    docsByTemplate: { ...bundle.docsByTemplate, [preset.id]: [doc] },
    pdfFiles: { ...bundle.pdfFiles, [docId]: file },
  };
}
