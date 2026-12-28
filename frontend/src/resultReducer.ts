import { computeFieldFingerprint, parseFieldInput, valuesEqual } from "./fieldUtils.ts";
import { hasDefinition, templateDefinition } from "./templateV2.ts";
import { validateSnapshot } from "./validateSnapshot.ts";
import type { PersistedDocSnapshot } from "./fieldUtils";
import type { Citation, DocState, FieldResult, SchemaField, TemplatePreset } from "./types";
import type {
  Binding,
  Cell,
  Cells,
  Coverage,
  Issue,
  ResultDoc,
  Row,
  Snapshot,
  Target,
  Template,
  UndoEntry,
  Value,
} from "./typesV2";

export function uid(prefix = "id"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return prefix + "_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function isV2(d: DocState | null | undefined): d is ResultDoc {
  return d?.version === 2;
}
export function hasResult(d: { version?: number; run_state?: string; fields?: Record<string, FieldResult> }) {
  return d.version === 2
    ? d.run_state === "complete" || d.run_state === "partial"
    : !!d.fields && Object.keys(d.fields).length > 0;
}
export function canExtract(d: DocState) {
  return (
    d.pages.length > 0 &&
    !d.active_job_id &&
    (!d.sourceStatus || ["ready", "partial"].includes(d.sourceStatus)) &&
    d.status !== "extracting" &&
    d.status !== "parsing" &&
    (!isV2(d) || hasDefinition(d.template_snapshot))
  );
}
export function canExport(d: DocState | Snapshot) {
  return hasResult(d) && (d.version !== 2 || hasDefinition(d.template_snapshot));
}
export function confirmed(c: FieldResult) {
  const r = c.confirmed_revision;
  return (
    !!r &&
    r.cell_revision === c.cell_revision &&
    r.evidence_revision === c.evidence_revision &&
    r.schema_fingerprint === c.schema_fingerprint
  );
}
export function isProtected(c?: FieldResult) {
  return (
    !!c &&
    (c.edited ||
      !!c.source_edited ||
      confirmed(c) ||
      c.issues?.includes("PRIOR_CONFIRMATION") ||
      (c.origin === "manual" && c.state !== "pending"))
  );
}
export function fingerprint(t: Template, f: SchemaField, row: boolean) {
  const base = computeFieldFingerprint(f);
  const rule = t.regions.find((r) =>
    r.kind === "table" ? row && r.columns.some((c) => c.key === f.key) : r.key === f.key,
  );
  if (!row && !rule && t.default_method === "smart") return base;
  return JSON.stringify([base, row, t.default_method, rule]);
}
export function cellAt(d: Snapshot, target: Target) {
  return (target.row_id === null ? d.fields : d.rows.find((r) => r.row_id === target.row_id)?.fields)?.[
    target.key
  ];
}

export function coverageFor(pages: number[], rows: number, multi: boolean): Coverage {
  return {
    requested_pages: pages,
    completed_pages: pages,
    missing_ranges: [],
    truncated: false,
    expected_rows: multi ? rows : null,
    observed_rows: rows,
    count_status: multi ? "exact" : "not_applicable",
    exclusions: [],
  };
}

export function makeCell(t: Template, f: SchemaField, row: boolean, input?: Partial<FieldResult>): Cell {
  const raw = input ?? {};
  const value = raw.value ?? null;
  const citations = raw.citations ?? [];
  const origin = raw.origin ?? (input ? "smart" : "manual");
  const machine = origin === "smart" || origin === "fixed";
  const state = raw.state ?? (!input ? "pending" : value == null ? "not_found" : "present");
  const model =
    raw.model_confidence !== undefined
      ? raw.model_confidence
      : origin === "smart"
        ? (raw.confidence ?? null)
        : null;
  const evidence =
    raw.evidence_status ?? (!citations.length ? "missing" : raw.edited ? "unverified" : "matched");
  const codes = new Set(raw.issues ?? []);
  if (value !== null && raw.ocr_confidence != null && raw.ocr_confidence < 0.85)
    codes.add("OCR_LOW_CONFIDENCE");
  if (value !== null && model != null && model < 0.8) codes.add("MODEL_LOW_CONFIDENCE");
  if (value !== null && evidence !== "matched") codes.add("EVIDENCE_" + evidence.toUpperCase());
  if (f.required && state !== "pending" && value === null) codes.add("REQUIRED_MISSING");
  const c: Cell = {
    value,
    original_value: raw.original_value === undefined ? (machine ? value : null) : raw.original_value,
    original_model_confidence: raw.original_model_confidence ?? (machine ? model : null),
    edited: raw.edited ?? false,
    source_edited: raw.source_edited ?? false,
    citations,
    original_citations: raw.original_citations ?? (machine ? citations : []),
    confidence: model ?? 0,
    not_found: state === "not_found",
    state,
    origin,
    model_confidence: model,
    ocr_confidence: raw.ocr_confidence ?? null,
    evidence_status: evidence,
    warning: raw.warning ?? null,
    issues: [...codes],
    needs_review: false,
    cell_revision: raw.cell_revision ?? 1,
    evidence_revision: raw.evidence_revision ?? 1,
    schema_fingerprint: raw.schema_fingerprint ?? fingerprint(t, f, row),
    confirmed_revision: raw.confirmed_revision ?? null,
  };
  c.needs_review =
    !confirmed(c) &&
    (!!raw.needs_review ||
      !!raw.warning ||
      c.issues.some((code) => !["OPTIONAL_EMPTY", "NATIVE_TEXT", "MANUAL_SOURCE"].includes(code)));
  return c;
}

export function cellsFor(t: Template, row: boolean, source: Record<string, Partial<FieldResult>> = {}) {
  const defs = row ? t.row_schema : t.schema;
  if (Object.keys(source).some((k) => !defs.some((f) => f.key === k)))
    throw new Error("INCOMPATIBLE_STRUCTURE");
  return Object.fromEntries(
    defs.map((f) => [f.key, makeCell(t, f, row, Object.hasOwn(source, f.key) ? source[f.key] : undefined)]),
  );
}

type InputRow = Partial<Omit<Row, "fields">> & { fields: Record<string, Partial<FieldResult>> };
type Input = Partial<Omit<Snapshot, "rows" | "fields">> &
  Pick<Snapshot, "doc_id" | "session_id" | "filename" | "template_snapshot"> & {
    template_id?: string;
    fields?: Record<string, Partial<FieldResult>>;
    rows?: InputRow[];
  };
export function makeResult(src: Input): Snapshot {
  const t = src.template_snapshot && templateDefinition(src.template_snapshot);
  if (
    ((!t || t.structure === "single") && src.rows?.length) ||
    (!t && Object.keys(src.fields ?? {}).length)
  ) {
    throw new Error("INCOMPATIBLE_STRUCTURE");
  }
  const rows: Row[] = (src.rows ?? []).map((r, i) => ({
    row_id: r.row_id ?? uid("row"),
    order: i + 1,
    fields: cellsFor(t!, true, r.fields),
    source_refs: r.source_refs ?? [],
    origin: r.origin ?? t!.default_method,
    row_revision: r.row_revision ?? 1,
  }));
  const revs = src.text_revision_by_page ?? {};
  const run = src.run_state ?? "never";
  const coverage =
    src.coverage ?? coverageFor(Object.keys(revs).map(Number), rows.length, !!t?.row_schema.length);
  if (run === "never" || run === "failed") {
    coverage.completed_pages = [];
    coverage.expected_rows = null;
    if (t?.row_schema.length) coverage.count_status = "unknown";
  }
  const d: Snapshot = {
    version: 2,
    session_id: src.session_id,
    doc_id: src.doc_id,
    filename: src.filename,
    import_batch_id: src.import_batch_id ?? src.doc_id,
    import_index: src.import_index ?? 0,
    queue_order: src.queue_order ?? 0,
    ...(src.source_doc_ids ? { source_doc_ids: src.source_doc_ids } : {}),
    binding: src.binding ?? {
      template_id: src.template_id ?? null,
      template_revision: t ? 1 : 0,
      origin: t ? "auto" : "none",
    },
    template_snapshot: t,
    text_revision_by_page: revs,
    base_revision: src.base_revision ?? 0,
    result_revision: src.result_revision ?? 1,
    structure: t?.structure ?? "single",
    run_state: run,
    coverage,
    fields: t ? cellsFor(t, false, src.fields) : {},
    rows,
    issues: src.issues ?? [],
    verified: src.verified ?? false,
    undo: src.undo ?? {},
    deleted_rows: src.deleted_rows ?? {},
  };
  return validateSums(d);
}

/** Convert a decimal spelling to scaled integers, without floating point summation. */
function decimal(value: number | string) {
  const [body, exp] = String(value).toLowerCase().split("e");
  const places = (body.split(".")[1]?.length ?? 0) - Number(exp ?? 0);
  return { num: BigInt(body.replace(".", "")), places };
}
export function validateSums(d: Snapshot, previous?: Snapshot): Snapshot {
  const checks = d.template_snapshot?.checks;
  const issues = d.issues.filter((i) => !["SUM_MISMATCH", "SUM_UNVERIFIED"].includes(i.code));
  if (hasResult(d))
    for (const c of checks ?? []) {
      const total = d.fields[c.document_field]?.value;
      const amounts = d.rows.map((r) => r.fields[c.row_field]?.value);
      const id = JSON.stringify(["sum", c.document_field, c.row_field]);
      const base = { issue_id: id, severity: "review" as const, key: c.document_field };
      function sumIssue(code: string, difference?: string): Issue {
        const prior = d.issues.find(
          (i) => i.issue_id === id && i.code === code && i.difference === difference,
        );
        if (prior?.resolution === "confirmed") {
          const same = (a: Cell | undefined, b: Cell) =>
            a &&
            a.value === b.value &&
            a.schema_fingerprint === b.schema_fingerprint &&
            a.evidence_revision === b.evidence_revision;
          if (!previous) return prior;
          const rows = new Map(previous.rows.map((r) => [r.row_id, r.fields[c.row_field]]));
          if (
            rows.size === d.rows.length &&
            same(previous.fields[c.document_field], d.fields[c.document_field]) &&
            previous.run_state === d.run_state &&
            JSON.stringify(previous.coverage) === JSON.stringify(d.coverage) &&
            d.rows.every((r) => same(rows.get(r.row_id), r.fields[c.row_field]))
          )
            return prior;
        }
        return { ...base, code, ...(difference !== undefined ? { difference } : {}) };
      }
      if (
        typeof total !== "number" ||
        !amounts.length ||
        amounts.some((v) => typeof v !== "number") ||
        d.run_state !== "complete" ||
        d.coverage.exclusions.length ||
        issues.some(
          (i) =>
            !i.resolution &&
            i.severity === "block" &&
            (!i.key || [c.row_field, c.document_field].includes(i.key)),
        )
      ) {
        issues.push(sumIssue("SUM_UNVERIFIED"));
        continue;
      }
      const parts = [total, c.tolerance, ...(amounts as number[])].map(decimal);
      const scale = Math.max(0, ...parts.map((p) => p.places));
      const [sum, tolerance, ...values] = parts.map((p) => p.num * 10n ** BigInt(scale - p.places));
      const diff = values.reduce((a, b) => a - b, sum);
      if (diff > tolerance || diff < -tolerance) {
        const raw = (diff < 0n ? -diff : diff).toString().padStart(scale + 1, "0");
        const difference =
          (diff < 0n ? "-" : "") + (scale ? raw.slice(0, -scale) + "." + raw.slice(-scale) : raw);
        issues.push(sumIssue("SUM_MISMATCH", difference));
      }
    }
  return { ...d, issues };
}

export function migrateSingle(
  session_id: string,
  snap: PersistedDocSnapshot,
  live: Pick<DocState, "blocks" | "pages">,
  template: TemplatePreset,
  queue_order: number,
) {
  const issues: Issue[] = [];
  const entries = Object.entries(snap.fields).map(([key, f]) => {
    const citations = f.citations.map((c) => {
      const found = live.blocks.find(
        (b) =>
          b.block_id === c.block_id &&
          b.page === c.page &&
          b.bbox.every((v, i) => Math.abs(v - c.bbox[i]) < 0.0001),
      );
      if (!found)
        issues.push({ issue_id: uid("old"), code: "SOURCE_CHANGED", severity: "block", page: c.page, key });
      return { ...c, source: "native" as const, text_revision: found ? 1 : 0 };
    });
    return [
      key,
      {
        ...f,
        citations,
        original_value: f.original_value === undefined && f.edited ? null : f.original_value,
      },
    ];
  });
  return makeResult({
    doc_id: snap.doc_id,
    filename: snap.filename,
    session_id,
    queue_order,
    template_id: template.id,
    template_snapshot: templateDefinition(template),
    base_revision: 1,
    text_revision_by_page: Object.fromEntries(live.pages.map((p) => [p.page, 1])),
    fields: Object.fromEntries(entries),
    issues,
    verified: snap.verified && !issues.length,
    run_state: entries.length ? "complete" : "never",
  });
}

export function attachResult(d: DocState, s: Snapshot, undoEntry?: UndoEntry): ResultDoc {
  return {
    ...d,
    ...s,
    template_id: s.binding.template_id ?? undefined,
    status: hasResult(s) ? "extracted" : d.pages.length ? "parsed" : d.status,
    undoEntry: undoEntry ?? (d.undoEntry?.id === s.undo.last ? d.undoEntry : undefined),
    batchUndoEntry: undoEntry?.batch_id
      ? undoEntry
      : s.undo.batch === d.batchUndoEntry?.id
        ? d.batchUndoEntry
        : undefined,
  };
}

/** The only path into IndexedDB. Exclude UI data, raw pages, blocks and temporary credentials. */
export function encodeSnapshot(d: Snapshot): Snapshot {
  const {
    version,
    session_id,
    doc_id,
    filename,
    import_batch_id,
    import_index,
    queue_order,
    source_doc_ids,
    binding,
    template_snapshot,
    text_revision_by_page,
    base_revision,
    result_revision,
    structure,
    run_state,
    coverage,
    fields,
    rows,
    issues,
    verified,
    undo,
    deleted_rows,
  } = d;
  return {
    version,
    session_id,
    doc_id,
    filename,
    import_batch_id,
    import_index,
    queue_order,
    ...(source_doc_ids ? { source_doc_ids } : {}),
    binding,
    template_snapshot: template_snapshot && templateDefinition(template_snapshot),
    text_revision_by_page,
    base_revision,
    result_revision,
    structure,
    run_state,
    coverage,
    fields,
    rows,
    issues,
    verified,
    undo,
    deleted_rows,
  };
}
export function decodeSnapshot(input: unknown): Snapshot {
  const d = input as Snapshot;
  validateSnapshot(d);
  return encodeSnapshot(d);
}

export const blockCodes = new Set([
  "COLUMN_CONFLICT",
  "LAYOUT_MISMATCH",
  "ROW_CONFLICT",
  "PARTIAL_COVERAGE",
  "COUNT_UNKNOWN",
  "SOURCE_CHANGED",
  "BOUNDARY_CONFLICT",
]);

export function isExcluded(d: Snapshot, row_id: string | null, key?: string) {
  return d.coverage.exclusions.some(
    (r) => (r.row_id ?? null) === row_id && (r.key ? key === r.key : !!row_id),
  );
}

export function blockers(d: Snapshot) {
  const found = d.issues.filter((i) => !i.resolution && (i.severity === "block" || blockCodes.has(i.code)));
  const c = d.coverage;
  const missing = c.requested_pages.some(
    (p) =>
      !c.completed_pages.includes(p) &&
      !c.exclusions.some((e) => e.page === p && !e.key && !e.bbox && !e.row_id),
  );
  const uncertain =
    d.structure !== "single" &&
    (!["exact", "confirmed"].includes(c.count_status) ||
      c.observed_rows !== d.rows.length ||
      c.expected_rows !== c.observed_rows);
  if (
    (missing || c.missing_ranges.length || c.truncated || uncertain || d.run_state === "partial") &&
    !found.some((i) => ["COUNT_UNKNOWN", "PARTIAL_COVERAGE"].includes(i.code))
  ) {
    found.push({ issue_id: "coverage", code: "PARTIAL_COVERAGE", severity: "block" });
  }
  for (const row of [{ row_id: null, fields: d.fields }, ...d.rows])
    for (const [key, c] of Object.entries(row.fields)) {
      if (isExcluded(d, row.row_id, key)) continue;
      if (
        (["blocked", "unreadable", "failed"].includes(c.state) ||
          c.issues.some((code) => blockCodes.has(code))) &&
        !found.some((i) => (i.row_id ?? null) === row.row_id && (!i.key || i.key === key))
      ) {
        found.push({
          issue_id: "cell:" + JSON.stringify([row.row_id, key]),
          code: "BLOCKED",
          severity: "block",
          key,
          row_id: row.row_id ?? undefined,
        });
      }
    }
  return found;
}

export function reviewCount(d: Snapshot) {
  const keys = new Set<string>();
  for (const r of [{ row_id: null, fields: d.fields }, ...d.rows])
    for (const [k, c] of Object.entries(r.fields)) {
      if (!isExcluded(d, r.row_id, k) && (c.needs_review || c.warning))
        keys.add(JSON.stringify([r.row_id, k]));
    }
  for (const i of d.issues)
    if (!i.resolution && i.severity !== "info" && !isExcluded(d, i.row_id ?? null, i.key))
      keys.add(i.key ? JSON.stringify([i.row_id ?? null, i.key]) : i.issue_id);
  return keys.size;
}

export function commitChange(before: Snapshot, updated: Snapshot, batch_id?: string) {
  if (before.doc_id !== updated.doc_id || before.session_id !== updated.session_id)
    throw new Error("REVISION_CONFLICT");
  const undo: UndoEntry = {
    id: uid("undo"),
    before: encodeSnapshot(before),
    after_revision: before.result_revision + 1,
    batch_id,
  };
  const next = validateSums(
    {
      ...updated,
      result_revision: undo.after_revision,
      undo: { ...updated.undo, last: undo.id, ...(batch_id ? { batch: undo.id } : {}) },
    },
    before,
  );
  if (
    next.verified &&
    (blockers(next).length || (before.verified && reviewCount(next) > reviewCount(before)))
  )
    next.verified = false;
  return { next, undo };
}

function bumped(fields: Cells, replaced: Cells = {}) {
  return Object.fromEntries(
    Object.entries(fields).map(([k, c]) => {
      const revision = Math.max(c.cell_revision, replaced[k]?.cell_revision ?? 0) + 1;
      return [
        k,
        {
          ...c,
          cell_revision: revision,
          confirmed_revision: confirmed(c) ? { ...c.confirmed_revision!, cell_revision: revision } : null,
        },
      ];
    }),
  );
}
export function restoreUndo(current: Snapshot, undo: UndoEntry) {
  const old = undo.before;
  if (
    current.doc_id !== old.doc_id ||
    current.session_id !== old.session_id ||
    current.result_revision !== undo.after_revision ||
    current.base_revision !== old.base_revision
  ) {
    throw new Error("REVISION_CONFLICT");
  }
  const currentRows = new Map(current.rows.map((r) => [r.row_id, r]));
  return {
    ...old,
    result_revision: current.result_revision + 1,
    fields: bumped(old.fields, current.fields),
    rows: old.rows.map((r) => {
      const now = currentRows.get(r.row_id);
      return {
        ...r,
        row_revision: Math.max(r.row_revision, now?.row_revision ?? 0) + 1,
        fields: bumped(r.fields, now?.fields),
      };
    }),
    undo: { ...old.undo, last: undefined },
  };
}

type Action =
  | ({ type: "edit"; value: Value; citations?: Citation[] } & Target)
  | ({ type: "confirm" } & Target)
  | ({ type: "restore" } & Target)
  | { type: "move"; row_id: string; to: number }
  | { type: "remove"; row_id: string }
  | { type: "split"; row_id: string; keys: string[] }
  | { type: "join"; row_id: string; appendText?: boolean }
  | { type: "separate"; row_id: string }
  | { type: "add"; after?: string }
  | { type: "verify"; verified: boolean; acceptReviews?: boolean }
  | { type: "bind"; template: Template; binding: Binding }
  | { type: "confirmCount" }
  | { type: "exclude"; issue_id: string; reason: string };

function confirmCell(c: Cell): Cell {
  if (["blocked", "unreadable", "failed", "pending"].includes(c.state)) throw new Error("BLOCKED");
  const rev = {
    cell_revision: c.cell_revision + 1,
    evidence_revision: c.evidence_revision,
    schema_fingerprint: c.schema_fingerprint,
  };
  return { ...c, ...rev, confirmed_revision: rev, needs_review: false, warning: null };
}

/** Explicit document approval accepts only the visible outstanding reviews.
 * Clean cells stay eligible for incremental extraction. Structural issues are
 * checked before this call and cannot be dismissed through this path. */
function acceptReviews(d: Snapshot): Snapshot {
  const addresses = new Set<string>();
  const issues = d.issues.map((i) => {
    if (i.resolution || i.severity !== "review" || isExcluded(d, i.row_id ?? null, i.key)) return i;
    if (i.key) addresses.add(JSON.stringify([i.row_id ?? null, i.key]));
    return { ...i, resolution: "confirmed" };
  });
  function accept(fields: Cells, row: string | null) {
    let next = fields;
    for (const [key, cell] of Object.entries(fields)) {
      if (isExcluded(d, row, key) || cell.state === "pending") continue;
      if (!cell.needs_review && !cell.warning && !addresses.has(JSON.stringify([row, key]))) continue;
      if (next === fields) next = { ...fields };
      next[key] = confirmCell(cell);
    }
    return next;
  }
  const rows = d.rows.map((row) => {
    const fields = accept(row.fields, row.row_id);
    return fields === row.fields ? row : { ...row, fields, row_revision: row.row_revision + 1 };
  });
  return { ...d, fields: accept(d.fields, null), rows, issues };
}

function editCell(c: Cell, a: Extract<Action, Target>, t: Template, def: SchemaField): Cell {
  if (a.type === "confirm") return confirmCell(c);
  const restoring = a.type === "restore";
  const value = restoring ? c.original_value : a.value;
  if (def.type === "Number" && value != null && typeof value !== "number") throw new Error("INVALID_NUMBER");
  const refs = restoring ? c.original_citations : (a.citations ?? []);
  const scores = refs.flatMap((r) => (r.ocr_confidence == null ? [] : [r.ocr_confidence]));
  const same = valuesEqual(c.original_value, value);
  const originalModel = c.original_model_confidence ?? c.model_confidence;
  const readable = refs.every((r) => r.text != null && r.source !== "manual_region");
  const sourceText = refs.map((r) => r.text ?? "").join(def.type === "List" ? "\n" : " ");
  const matches = readable && valuesEqual(parseFieldInput(sourceText, def.type), value);
  return makeCell(t, def, !!a.row_id, {
    ...c,
    value,
    edited: !same,
    state: value === null ? "not_found" : "present",
    origin: restoring ? (originalModel != null ? "smart" : "fixed") : refs.length ? "selection" : "manual",
    original_model_confidence: originalModel,
    model_confidence: restoring ? originalModel : null,
    source_edited: !restoring && (!!a.citations || c.source_edited),
    citations: refs,
    ocr_confidence: scores.length ? Math.min(...scores) : null,
    evidence_status: !refs.length
      ? "missing"
      : (restoring && refs.every((r) => r.source !== "manual_region")) || matches
        ? "matched"
        : "unverified",
    issues: restoring
      ? c.issues.filter((code) => !code.startsWith("EVIDENCE_") && code !== "REQUIRED_MISSING")
      : [],
    cell_revision: c.cell_revision + 1,
    evidence_revision: c.evidence_revision + 1,
    confirmed_revision: null,
    warning: null,
    needs_review: false,
    schema_fingerprint: fingerprint(t, def, !!a.row_id),
  });
}

function reconcileRow(d: Snapshot, row_id: string, reason: string) {
  const fixed = d.issues.filter((i) => i.row_id === row_id && !i.resolution && i.code === "ROW_CONFLICT");
  if (!fixed.length) return;
  d.issues = d.issues.map((i) => (fixed.includes(i) ? { ...i, resolution: reason } : i));
  const missing = d.coverage.missing_ranges.filter(
    (gap) =>
      gap.reason !== "ROW_CONFLICT" ||
      !fixed.some((i) => i.page === gap.page && JSON.stringify(i.bbox) === JSON.stringify(gap.bbox)),
  );
  d.coverage = { ...d.coverage, missing_ranges: missing };
}

function reshape(d: Snapshot, a: Extract<Action, { type: "split" | "join" }>) {
  const t = d.template_snapshot!;
  const rows = [...d.rows];
  const pos = rows.findIndex((r) => r.row_id === a.row_id);
  if (pos < 0 || (a.type === "join" && pos === 0)) throw new Error("ROW_CONFLICT");
  const item = rows[pos];
  const refs = (fields: Cells) => Object.values(fields).flatMap((f) => f.citations);
  reconcileRow(d, item.row_id, a.type);
  if (a.type === "split") {
    const keys = new Set(a.keys);
    if (
      !keys.size ||
      keys.size >= t.row_schema.length ||
      [...keys].some((k) => !Object.hasOwn(item.fields, k))
    )
      throw new Error("ROW_CONFLICT");
    const fresh = uid("row"),
      left = { ...item.fields },
      right = cellsFor(t, true);
    for (const f of t.row_schema) {
      if (keys.has(f.key)) {
        right[f.key] = item.fields[f.key];
        left[f.key] = makeCell(t, f, true, {
          origin: "manual",
          value: null,
          cell_revision: right[f.key].cell_revision + 1,
        });
      } else if (f.required) right[f.key] = makeCell(t, f, true, { origin: "manual", value: null });
    }
    rows.splice(
      pos,
      1,
      { ...item, fields: left, source_refs: refs(left), row_revision: item.row_revision + 1 },
      {
        row_id: fresh,
        order: pos + 2,
        fields: right,
        source_refs: refs(right),
        origin: "manual",
        row_revision: 1,
      },
    );
    d.issues = d.issues.map((i) =>
      i.row_id === item.row_id && i.key && keys.has(i.key) ? { ...i, row_id: fresh } : i,
    );
  } else {
    const before = rows[pos - 1];
    const fields = { ...before.fields };
    for (const f of t.row_schema) {
      const one = fields[f.key],
        two = item.fields[f.key];
      if (two.value === null) continue;
      if (one.value === null) {
        fields[f.key] = two;
        continue;
      }
      if (!a.appendText || f.type !== "String") throw new Error("ROW_CONFLICT");
      fields[f.key] = editCell(
        one,
        {
          type: "edit",
          row_id: before.row_id,
          key: f.key,
          value: one.value + " " + two.value,
          citations: [...one.citations, ...two.citations],
        },
        t,
        f,
      );
    }
    rows.splice(pos - 1, 2, {
      ...before,
      fields,
      row_revision: before.row_revision + 1,
      source_refs: refs(fields),
    });
    d.issues = d.issues.map((i) =>
      i.row_id === item.row_id && !i.resolution ? { ...i, row_id: before.row_id } : i,
    );
    d.deleted_rows = { ...d.deleted_rows, [item.row_id]: d.result_revision + 1 };
  }
  d.rows = rows.map((r, i) => ({ ...r, order: i + 1 }));
  d.coverage = {
    ...d.coverage,
    observed_rows: rows.length,
    ...(d.coverage.count_status === "unknown"
      ? {}
      : { expected_rows: rows.length, count_status: "confirmed" as const }),
  };
}

export function transition(d: Snapshot, a: Action) {
  const t = d.template_snapshot;
  if (a.type === "bind") {
    if (hasResult(d)) throw new Error("REPLACEMENT_REQUIRES_PREVIEW");
    return commitChange(
      d,
      makeResult({
        ...encodeSnapshot(d),
        fields: {},
        rows: [],
        template_snapshot: a.template,
        binding: a.binding,
        run_state: "never",
        verified: false,
        coverage: undefined,
      }),
    );
  }
  if (!t) throw new Error("MISSING_TEMPLATE");
  if (a.type === "verify") {
    if (a.verified && (!hasResult(d) || blockers(d).length || (reviewCount(d) > 0 && !a.acceptReviews)))
      throw new Error("BLOCKED");
    const reviewed = a.verified && a.acceptReviews && reviewCount(d) ? acceptReviews(d) : d;
    if (a.verified && reviewCount(reviewed)) throw new Error("BLOCKED");
    return commitChange(d, { ...reviewed, verified: a.verified });
  }
  let next: Snapshot = { ...encodeSnapshot(d), verified: false };
  if (!hasResult(d)) {
    next.run_state = "complete";
    next.coverage = coverageFor(
      Object.keys(d.text_revision_by_page).map(Number),
      d.rows.length,
      !!t.row_schema.length,
    );
  }
  if ("key" in a) {
    const old = cellAt(d, a);
    const def = (a.row_id === null ? t.schema : t.row_schema).find((f) => f.key === a.key);
    if (!old || !def) throw new Error("TARGET_MISSING");
    const c = editCell(old, a, t, def);
    if (a.type !== "confirm" && isExcluded(d, a.row_id, a.key)) {
      next.coverage = {
        ...d.coverage,
        exclusions: d.coverage.exclusions.filter(
          (e) => !((e.row_id ?? null) === a.row_id && e.key === a.key),
        ),
      };
    }
    if (a.row_id === null) next.fields = { ...d.fields, [a.key]: c };
    else
      next.rows = d.rows.map((r) =>
        r.row_id === a.row_id
          ? { ...r, fields: { ...r.fields, [a.key]: c }, row_revision: r.row_revision + 1 }
          : r,
      );
    next.issues = d.issues.map((i) => {
      if (i.key !== a.key || (i.row_id ?? null) !== a.row_id || i.resolution) return i;
      if (i.severity === "block") {
        if (
          a.type !== "confirm" ||
          !["manual", "selection"].includes(old.origin) ||
          !["COLUMN_CONFLICT", "SOURCE_CHANGED", "BLOCKED"].includes(i.code)
        )
          return i;
      }
      return { ...i, resolution: a.type === "confirm" ? "confirmed" : "changed" };
    });
  } else if (a.type === "join" || a.type === "split") {
    reshape(next, a);
  } else if (a.type === "separate") {
    if (!d.rows.some((r) => r.row_id === a.row_id)) throw new Error("ROW_CONFLICT");
    reconcileRow(next, a.row_id, "separate");
  } else if (a.type === "confirmCount") {
    if (
      d.coverage.missing_ranges.length ||
      d.coverage.truncated ||
      d.issues.some((i) => !i.resolution && i.code === "ROW_CONFLICT")
    )
      throw new Error("BLOCKED");
    next.coverage = {
      ...d.coverage,
      count_status: "confirmed",
      observed_rows: d.rows.length,
      expected_rows: d.rows.length,
    };
    next.issues = d.issues.map((i) => (i.code === "COUNT_UNKNOWN" ? { ...i, resolution: "confirmed" } : i));
    next.run_state = "complete";
  } else if (a.type === "exclude") {
    const issue = d.issues.find((i) => i.issue_id === a.issue_id && !i.resolution);
    if (!issue || !a.reason.trim()) throw new Error("REASON_REQUIRED");
    const exclusion = {
      reason: a.reason.trim(),
      page: issue.page ?? 1,
      bbox: issue.bbox,
      row_id: issue.row_id,
      key: issue.key,
      revision: d.result_revision,
    };
    next.issues = d.issues.map((i) => (i === issue ? { ...i, resolution: "excluded" } : i));
    const gaps = d.coverage.missing_ranges.filter(
      (r) =>
        !(
          r.page === (issue.page ?? 1) &&
          r.reason === issue.code &&
          r.key === issue.key &&
          JSON.stringify(r.bbox) === JSON.stringify(issue.bbox)
        ),
    );
    next.coverage = {
      ...d.coverage,
      missing_ranges: gaps,
      exclusions: [...d.coverage.exclusions, exclusion],
    };
    if (
      !gaps.length &&
      !next.issues.some((i) => i.severity === "block" && !i.resolution) &&
      !next.coverage.truncated
    )
      next.run_state = "complete";
  } else {
    if (!t.row_schema.length) throw new Error("INCOMPATIBLE_STRUCTURE");
    const rows = [...d.rows];
    if (a.type === "add") {
      const pos = a.after ? rows.findIndex((r) => r.row_id === a.after) + 1 : rows.length;
      rows.splice(pos, 0, {
        row_id: uid("row"),
        origin: "manual",
        fields: cellsFor(
          t,
          true,
          Object.fromEntries(
            t.row_schema
              .filter((f) => f.required)
              .map((f) => [f.key, { origin: "manual" as const, value: null }]),
          ),
        ),
        order: pos + 1,
        row_revision: 1,
        source_refs: [],
      });
    } else {
      const pos = rows.findIndex((r) => r.row_id === a.row_id);
      if (pos < 0) throw new Error("ROW_CONFLICT");
      const [r] = rows.splice(pos, 1);
      if (a.type === "remove") {
        next.deleted_rows = { ...d.deleted_rows, [r.row_id]: d.result_revision + 1 };
        reconcileRow(next, a.row_id, "removed");
        next.issues = next.issues.map((i) => (i.row_id === a.row_id ? { ...i, resolution: "removed" } : i));
      } else rows.splice(Math.max(0, Math.min(a.to, rows.length)), 0, r);
    }
    next.rows = rows.map((r, i) =>
      r.order === i + 1 ? r : { ...r, order: i + 1, row_revision: r.row_revision + 1 },
    );
    if (a.type !== "move")
      next.coverage = {
        ...next.coverage,
        observed_rows: rows.length,
        ...(next.coverage.count_status === "unknown"
          ? {}
          : { expected_rows: rows.length, count_status: "confirmed" as const }),
      };
  }
  if (next.run_state === "partial" && !blockers({ ...next, run_state: "complete" }).length)
    next.run_state = "complete";
  return commitChange(d, next);
}

export function updateDefinition(doc: ResultDoc, t: Template, freezeId: string): ResultDoc {
  const old = doc.template_snapshot;
  if (!old || JSON.stringify(old) === JSON.stringify(t)) return doc;
  const incompatible = (previous: SchemaField[], next: SchemaField[], row = false) =>
    previous.some((f) => {
      const fresh = next.find((n) => n.key === f.key);
      if (!fresh) return true;
      if (fresh.type === f.type || [fresh.type, f.type].every((type) => type === "String" || type === "Date"))
        return false;
      return (row ? doc.rows : [doc]).some((item) => item.fields[f.key]?.value != null);
    });
  if (
    hasResult(doc) &&
    (t.structure !== old.structure ||
      incompatible(old.schema, t.schema) ||
      incompatible(old.row_schema, t.row_schema, true))
  ) {
    const binding = { ...doc.binding, template_id: freezeId, origin: "sample" as const };
    return attachResult(doc, commitChange(doc, { ...doc, binding }).next);
  }
  let invalidate = false;
  const upgrade = (fields: Cells, row: boolean) =>
    Object.fromEntries(
      (row ? t.row_schema : t.schema).map((f) => {
        const prev = fields[f.key];
        if (!prev) return [f.key, makeCell(t, f, row)];
        const changed =
          fingerprint(old, (row ? old.row_schema : old.schema).find((c) => c.key === f.key)!, row) !==
          fingerprint(t, f, row);
        if (changed) invalidate = true;
        const codes = prev.issues.filter((code) => !["REQUIRED_MISSING", "SCHEMA_CHANGED"].includes(code));
        const outdated = prev.state !== "pending" && prev.schema_fingerprint !== fingerprint(t, f, row);
        if (outdated) codes.push("SCHEMA_CHANGED");
        if (changed && confirmed(prev) && !codes.includes("PRIOR_CONFIRMATION"))
          codes.push("PRIOR_CONFIRMATION");
        const next = makeCell(t, f, row, {
          ...prev,
          issues: codes,
          needs_review:
            prev.needs_review &&
            !prev.issues.some((code) => ["REQUIRED_MISSING", "SCHEMA_CHANGED"].includes(code)),
          ...(changed ? { confirmed_revision: null, cell_revision: prev.cell_revision + 1 } : {}),
        });
        if (next.needs_review && !prev.needs_review) invalidate = true;
        return [f.key, next];
      }),
    );
  const fields = upgrade(doc.fields, false);
  const rows = doc.rows.map((r) => ({ ...r, fields: upgrade(r.fields, true) }));
  const binding = { ...doc.binding, template_revision: doc.binding.template_revision + 1 };
  const { next, undo } = commitChange(doc, {
    ...doc,
    fields,
    rows,
    binding,
    template_snapshot: t,
    verified: doc.verified && !invalidate,
  });
  return attachResult(doc, next, undo);
}
