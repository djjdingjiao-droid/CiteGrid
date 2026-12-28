/** Validate each stored document independently. Never fill in missing result data
 * from the live manifest or a v1 copy when a v2 record is corrupt.
 */
import { templateDefinition, validBox } from "./templateV2.ts";
import type { Citation, SchemaField } from "./types";
import type { Cells, CoverageRange, Snapshot, Value } from "./typesV2";

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("CORRUPT_SNAPSHOT");
}
const object = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown) => typeof v === "string" && v.length > 0;
const rev = (n: number) => Number.isSafeInteger(n) && n >= 0;
const page = (n: number) => rev(n) && n > 0;
const score = (n: number | null | undefined) => n == null || (Number.isFinite(n) && n >= 0 && n <= 1);
const origin = (s: string) => ["fixed", "smart", "selection", "manual"].includes(s);
const strings = (v: unknown) => Array.isArray(v) && v.every((item) => typeof item === "string");
const ref = (r: Citation) =>
  r &&
  page(r.page) &&
  validBox(r.bbox) &&
  score(r.ocr_confidence) &&
  (r.text_revision == null || rev(r.text_revision)) &&
  (r.parent_block_ids == null || strings(r.parent_block_ids));
const range = (r: CoverageRange) => r && page(r.page) && id(r.reason) && (r.bbox == null || validBox(r.bbox));
function validValue(value: Value, type: SchemaField["type"]) {
  if (value === null) return true;
  if (type === "Number") return Number.isFinite(value);
  if (type === "List") return strings(value);
  return typeof value === "string";
}

function cells(fields: Cells, schema: SchemaField[]) {
  check(object(fields) && Object.keys(fields).length === schema.length);
  for (const f of schema) {
    const c = fields[f.key];
    check(Object.hasOwn(fields, f.key) && c && rev(c.cell_revision) && rev(c.evidence_revision));
    check(["pending", "present", "not_found", "unreadable", "failed", "blocked"].includes(c.state));
    check(origin(c.origin) && typeof c.schema_fingerprint === "string" && strings(c.issues));
    check(
      typeof c.edited === "boolean" &&
        typeof c.needs_review === "boolean" &&
        typeof c.source_edited === "boolean",
    );
    check(validValue(c.value, f.type) && validValue(c.original_value, f.type));
    check((c.state === "present") === (c.value !== null));
    check(score(c.model_confidence) && score(c.ocr_confidence) && score(c.original_model_confidence));
    check(["matched", "partial", "mismatch", "missing", "unverified"].includes(c.evidence_status));
    check(Array.isArray(c.citations) && c.citations.every(ref));
    check(Array.isArray(c.original_citations) && c.original_citations.every(ref));
    const confirm = c.confirmed_revision;
    check(
      confirm == null ||
        (rev(confirm.cell_revision) &&
          rev(confirm.evidence_revision) &&
          typeof confirm.schema_fingerprint === "string"),
    );
  }
}

export function validateSnapshot(d: Snapshot) {
  check(d && d.version === 2 && id(d.doc_id) && id(d.session_id) && id(d.filename));
  check(id(d.import_batch_id) && rev(d.import_index) && rev(d.queue_order));
  check(d.source_doc_ids == null || strings(d.source_doc_ids));
  check(
    object(d.binding) && rev(d.binding.template_revision) && rev(d.result_revision) && rev(d.base_revision),
  );
  check(object(d.undo) && Object.values(d.undo).every((v) => v == null || id(v)));
  check(object(d.deleted_rows) && Object.values(d.deleted_rows).every(rev));
  check(
    object(d.text_revision_by_page) &&
      Object.entries(d.text_revision_by_page).every(([p, v]) => page(Number(p)) && rev(v)),
  );
  check(typeof d.verified === "boolean" && ["never", "complete", "failed", "partial"].includes(d.run_state));
  const t = d.template_snapshot && templateDefinition(d.template_snapshot);
  check(
    t
      ? id(d.binding.template_id) && d.structure === t.structure
      : d.template_snapshot === null &&
          !d.binding.template_id &&
          d.run_state === "never" &&
          d.structure === "single",
  );

  const c = d.coverage;
  check(
    c &&
      Array.isArray(c.requested_pages) &&
      c.requested_pages.every(page) &&
      Array.isArray(c.completed_pages) &&
      c.completed_pages.every(page),
  );
  check(
    Array.isArray(c.missing_ranges) &&
      c.missing_ranges.every(range) &&
      Array.isArray(c.exclusions) &&
      c.exclusions.every(range),
  );
  check(
    typeof c.truncated === "boolean" &&
      rev(c.observed_rows) &&
      (c.expected_rows === null || rev(c.expected_rows)),
  );
  check(["exact", "confirmed", "unknown", "not_applicable"].includes(c.count_status));
  check(
    Array.isArray(d.issues) &&
      d.issues.every(
        (i) =>
          i &&
          id(i.issue_id) &&
          id(i.code) &&
          ["info", "review", "block"].includes(i.severity) &&
          (i.bbox == null || validBox(i.bbox)),
      ),
  );
  cells(d.fields, t?.schema ?? []);
  check(Array.isArray(d.rows) && (t?.row_schema.length || !d.rows.length));
  const seen = new Set<string>();
  for (const [index, row] of d.rows.entries()) {
    check(row && id(row.row_id) && !seen.has(row.row_id) && row.order === index + 1 && rev(row.row_revision));
    check(origin(row.origin) && Array.isArray(row.source_refs) && row.source_refs.every(ref));
    seen.add(row.row_id);
    cells(row.fields, t!.row_schema);
  }
}
