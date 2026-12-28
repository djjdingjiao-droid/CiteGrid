import test from "node:test";
import assert from "node:assert/strict";
import { samples } from "./samples.mjs";
import { reviewTargets, nextReview, hitSources } from "../src/review.ts";
import { transition, blockers, reviewCount, validateSums, confirmed } from "../src/resultReducer.ts";
import { refreshSource } from "../src/documentV2.ts";

test("AC11 next review uses queue order then master then current row order and skips exclusions", () => {
  const [a, b] = samples("records_5x2"),
    [c] = samples("master_0007");
  c.queue_order = 3;
  const main = c.template_snapshot.schema[0].key;
  c.fields[main].needs_review = true;
  c.rows[0].fields.amount.needs_review = true;
  a.rows[3].fields.qty.needs_review = true;
  b.issues = [
    { code: "COLUMN_CONFLICT", issue_id: "old", severity: "block", row_id: b.rows[4].row_id, key: "amount" },
  ];
  const targets = reviewTargets([c, b, a]);
  assert.deepEqual(
    targets.map((r) => r.doc_id),
    [a.doc_id, b.doc_id, c.doc_id, c.doc_id],
  );
  assert.equal(targets[2].row_id, null);
  assert.deepEqual(nextReview([c, b, a], targets[3]), targets[0]);
  const excluded = transition(b, { type: "exclude", issue_id: "old", reason: "Not supplied" }).next;
  assert.deepEqual(reviewTargets([excluded]), []);
});
test("AC12 confirmation of a total is valid only for the underlying amounts and sources", () => {
  const [c] = samples("master_0007");
  const key = c.template_snapshot.checks[0].document_field;
  const row = c.rows[0];
  let d = transition(c, { type: "edit", key: "amount", row_id: row.row_id, value: 333 }).next;
  assert.ok(d.issues.some((i) => i.code === "SUM_MISMATCH" && !i.resolution));
  d = transition(d, { type: "confirm", key, row_id: null }).next;
  assert.ok(d.issues.some((i) => i.code === "SUM_MISMATCH" && i.resolution));
  const next = transition(d, { type: "edit", key: "amount", row_id: row.row_id, value: 334 }).next;
  assert.ok(next.issues.some((i) => i.code === "SUM_MISMATCH" && !i.resolution));
  assert.ok(reviewCount(next) >= 2);
  assert.equal(validateSums(next).issues.filter((i) => i.code === "SUM_MISMATCH").length, 1);
  assert.equal(blockers(next).length, 0);
});

test("AC07/20 crop evidence rebinds only if its parents survive and the changed area is disjoint", () => {
  const [d] = samples("records_5x2");
  const cell = d.rows[0].fields.amount;
  const ref = {
    page: 1,
    bbox: [0.6, 0.1, 0.7, 0.2],
    text_revision: 1,
    source: "local_ocr",
    block_id: null,
    evidence_id: "ev0",
    parent_block_ids: ["old"],
    ocr_confidence: 0.99,
    text: "20.00",
  };
  cell.citations = cell.original_citations = [ref];
  const before = transition(d, { type: "confirm", row_id: d.rows[0].row_id, key: "amount" }).next;
  const wire = {
    doc_id: d.doc_id,
    filename: d.filename,
    status: "ready",
    kind: "image",
    revision: 2,
    pages: [{ page: 1, status: "ready", text_revision: 2 }],
    blocks: [{ block_id: "new", page: 1, bbox: [0.5, 0.1, 0.72, 0.2], text_revision: 2 }],
    warnings: [],
  };
  const change = {
    revision: 2,
    block_map: { old: "new" },
    changed_pages: [1],
    changed_regions: [{ page: 1, bbox: [0.1, 0.1, 0.14, 0.14] }],
  };
  const after = refreshSource(before, wire, change).rows[0].fields.amount;
  assert.deepEqual(after.citations[0].parent_block_ids, ["new"]);
  assert.equal(after.citations[0].text_revision, 2);
  assert.equal(after.citations[0].evidence_id, "ev0");
  assert.ok(confirmed(after));
  for (const patch of [
    { block_map: {} },
    { changed_regions: [{ page: 1, bbox: [0.6, 0.1, 0.7, 0.2] }] },
    { changed_regions: undefined },
  ]) {
    const stale = refreshSource(before, wire, { ...change, ...patch }).rows[0].fields.amount;
    assert.ok(stale.issues.includes("SOURCE_CHANGED"));
    assert.ok(!confirmed(stale));
  }
});
test("AC06 a shared highlight maps to all and only the actual cells at the pointer", () => {
  const [d] = samples("records_5x2");
  const source = d.rows[0].fields.amount.citations[0];
  const boxes = [
    { row_id: "a", key: "total", citation: source },
    { row_id: "b", key: "total", citation: source },
    { row_id: "z", key: "other", citation: d.rows[3].fields.amount.citations[0] },
  ];
  assert.deepEqual(
    hitSources(boxes, [0.66, 0.14]).map((x) => x.row_id),
    ["a", "b"],
  );
  assert.deepEqual(hitSources(boxes, [0.71, 0.16]), []);
});

test("AC12 a semantic change invalidates confirmation only for its own column; pure display edits are harmless", async () => {
  const { updateDefinition } = await import("../src/resultReducer.ts");
  const [s] = samples("records_5x2");
  const target = { row_id: s.rows[0].row_id, key: "amount" };
  const d = transition(s, { type: "confirm", ...target }).next;
  const renamed = structuredClone(d.template_snapshot);
  renamed.row_schema[3].label = "总价";
  const view = { ...d, pages: [{}], blocks: [], verified: true };
  const shown = updateDefinition(view, renamed, "previous");
  assert.ok(confirmed(shown.rows[0].fields.amount));
  assert.ok(shown.verified);
  const revised = structuredClone(renamed);
  revised.row_schema[3].desc = "含税金额";
  const changed = updateDefinition(shown, revised, "previous");
  assert.ok(!confirmed(changed.rows[0].fields.amount));
  assert.ok(!changed.verified);
  assert.ok(
    changed.rows.every(
      (r) => r.fields.amount.issues.includes("SCHEMA_CHANGED") && r.fields.amount.needs_review,
    ),
  );
  assert.ok(changed.rows.every((r) => !r.fields.qty.needs_review));
  const old = structuredClone(revised);
  old.row_schema[3].type = "String";
  const kept = updateDefinition(changed, old, "previous");
  assert.equal(kept.binding.template_id, "previous");
  assert.equal(kept.rows[0].fields.amount.value, 20);
  assert.equal(kept.template_snapshot.row_schema[3].type, "Number");
});
test("duplicate sum checks are not a valid template", () => {
  const [s] = samples("master_0007");
  const def = structuredClone(s.template_snapshot);
  def.checks.push({ ...def.checks[0] });
  assert.throws(() => transition({ ...s, template_snapshot: def }, { type: "add" }), /INVALID_TEMPLATE/);
});

test("AC12 approving outstanding reviews confirms only affected cells at their current revision", async () => {
  const { preflight, localExport } = await import("../src/exportV2.ts");
  const { restoreUndo } = await import("../src/resultReducer.ts");
  const [c] = samples("master_0007");
  const target = { key: "amount", row_id: c.rows[0].row_id };
  const d = transition(c, { type: "edit", ...target, value: 197 }).next;
  const other = d.rows[2].fields.item;
  Object.assign(other, {
    needs_review: true,
    warning: "Check the source",
    issues: ["OCR_LOW_CONFIDENCE"],
    ocr_confidence: 0.68,
    model_confidence: 0.99,
  });
  assert.equal(reviewCount(d), 3);
  assert.throws(() => transition(d, { type: "verify", verified: true }), /BLOCKED/);
  const { next, undo } = transition(d, { type: "verify", verified: true, acceptReviews: true });
  assert.equal(reviewCount(next), 0);
  assert.deepEqual(reviewTargets([next]), []);
  assert.ok(next.verified);
  assert.ok(confirmed(next.rows[0].fields.amount));
  assert.ok(confirmed(next.rows[2].fields.item));
  assert.ok(confirmed(next.fields.total));
  assert.ok(!confirmed(next.rows[0].fields.qty));
  assert.ok(!confirmed(other));
  assert.ok(next.issues.some((i) => i.code === "SUM_MISMATCH" && i.resolution === "confirmed"));
  const opts = { format: "json", includeCitations: true, verifiedOnly: true, lang: "zh" };
  assert.equal(preflight([next], opts).review, 0);
  const cell = JSON.parse(localExport([next], opts)).documents[0].rows[2].fields.item;
  assert.equal(cell.confirmed, true);
  assert.equal(cell.needs_review, false);
  assert.equal(cell.ocr_confidence, 0.68);
  assert.equal(cell.model_confidence, 0.99);
  const restored = restoreUndo(next, undo);
  assert.equal(reviewCount(restored), 3);
  assert.equal(restored.verified, false);
  const after = transition(next, { type: "edit", ...target, value: 196 }).next;
  assert.ok(!after.verified);
  assert.ok(!confirmed(after.rows[0].fields.amount));
  assert.ok(confirmed(after.rows[2].fields.item));
  assert.ok(after.issues.some((i) => i.code === "SUM_MISMATCH" && !i.resolution));
});
test("AC12 explicit approval never dismisses a structural issue, even when accepted in bulk", () => {
  const [c] = samples("master_0007");
  const d = transition(c, { type: "edit", key: "item", row_id: c.rows[0].row_id, value: "replacement" }).next;
  d.issues.push({
    issue_id: "conflict",
    row_id: c.rows[0].row_id,
    key: "amount",
    code: "COLUMN_CONFLICT",
    severity: "block",
  });
  assert.throws(() => transition(d, { type: "verify", verified: true, acceptReviews: true }), /BLOCKED/);
  assert.ok(!confirmed(d.rows[0].fields.item));
});
