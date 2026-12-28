import test from "node:test";
import assert from "node:assert/strict";
import { samples, fixture } from "./samples.mjs";
import { makeResult, transition, blockers, restoreUndo } from "../src/resultReducer.ts";
import { alignRows, mergeCandidate } from "../src/rowAlignment.ts";
import { exportPayload, localExport } from "../src/exportV2.ts";
import { templateFromGrid, moveLine, gridFromHint } from "../src/tableDraft.ts";

const proposal = (d) => ({
  doc_id: d.doc_id,
  base_revision: d.base_revision,
  method: "fixed",
  template_revision: 1,
  coverage: structuredClone(d.coverage),
  fields: structuredClone(d.fields),
  issues: [],
  warnings: [],
  partial: false,
  rows: structuredClone(d.rows).map((r, i) => ({
    candidate_id: "p" + i,
    fields: r.fields,
    source_refs: Object.values(r.fields).flatMap((f) => f.citations),
  })),
});
const opts = {
  format: "json",
  lang: "zh",
  includeCitations: false,
  verifiedOnly: false,
  allowPartial: false,
};

test("AC11 business keys and references survive row reorder, same-value amounts and in-flight protection", () => {
  const [base] = samples("records_5x2");
  const p = proposal(base);
  const target = base.rows[1].row_id;
  const moved = transition(base, { type: "move", row_id: target, to: 4 }).next;
  const edited = transition(moved, { type: "edit", row_id: target, key: "amount", value: 385 }).next;
  p.rows[1].fields.amount.value = 304;
  p.rows[3].fields.amount.value = 499;
  const changed = mergeCandidate(edited, base, p, { incremental: true, keys: ["amount"] });
  assert.equal(changed.next.rows[4].fields.amount.value, 385);
  assert.equal(changed.next.rows[2].fields.amount.value, 499);
  assert.equal(changed.next.rows[4].row_id, target);
  assert.equal(changed.protectedCount, 1);
  const deleted = transition(base, { type: "remove", row_id: target }).next;
  assert.throws(() => mergeCandidate(deleted, base, p, { incremental: true }), /ROW_CONFLICT/);
  const duplicate = structuredClone(p);
  duplicate.rows[1].fields.order_no.value = duplicate.rows[0].fields.order_no.value;
  assert.equal(alignRows(base, duplicate.rows).conflicts.length, 2);
  assert.throws(() => mergeCandidate(base, base, duplicate, { incremental: true }), /ROW_CONFLICT/);
  assert.throws(() => mergeCandidate(base, base, { ...p, base_revision: 2 }), /REVISION_CONFLICT/);
});
test("AC21 failed crop retains old value, masks delivery, and needs an actual correction before verification", () => {
  const [base] = samples("records_5x2"),
    p = proposal(base);
  const dest = { key: "amount", row_id: base.rows[3].row_id };
  p.rows[3].fields.amount = { value: 20399, state: "blocked", citations: [], issues: ["COLUMN_CONFLICT"] };
  p.issues = [
    { code: "COLUMN_CONFLICT", issue_id: "b", candidate_id: "p3", key: "amount", severity: "block" },
  ];
  p.partial = true;
  assert.throws(() => mergeCandidate(base, base, p), /PARTIAL/);
  const { next, undo } = mergeCandidate(base, base, p, { allowPartial: true });
  assert.equal(next.rows[3].fields.amount.value, 399);
  assert.equal(next.verified, false);
  assert.throws(() => transition(next, { type: "verify", verified: true, acceptReviews: true }), /BLOCKED/);
  assert.throws(() => exportPayload([next], opts), /PARTIAL/);
  assert.equal(
    JSON.parse(localExport([next], { ...opts, allowPartial: true })).documents[0].rows[3].fields.amount.value,
    null,
  );
  assert.equal(restoreUndo(next, undo).verified, true);
  const edit = transition(next, { ...dest, type: "edit", value: 399 }).next;
  assert.ok(blockers(edit).length);
  const resolved = transition(edit, { ...dest, type: "confirm" }).next;
  assert.equal(blockers(resolved).length, 0);
  assert.equal(resolved.run_state, "complete");
  assert.equal(
    transition(resolved, { type: "verify", verified: true, acceptReviews: true }).next.verified,
    true,
  );
});
test("AC27 empty requires explicit acceptance, structural mismatch never rebinds", () => {
  const [d] = samples("records_5x2");
  const p = proposal(d);
  p.rows = [];
  p.coverage.expected_rows = 0;
  p.coverage.observed_rows = 0;
  assert.throws(() => mergeCandidate(d, d, p), /EMPTY/);
  assert.equal(mergeCandidate(d, d, p, { allowZero: true }).next.rows.length, 0);
  p.partial = true;
  p.issues = [{ code: "LAYOUT_MISMATCH", severity: "block", issue_id: "m" }];
  assert.throws(() => mergeCandidate(d, d, p, { allowZero: true, allowPartial: true }), /LAYOUT_MISMATCH/);
  const empty = makeResult({
    ...d,
    template_snapshot: null,
    binding: { template_id: null, origin: "none", template_revision: 0 },
    rows: [],
    fields: {},
    run_state: "never",
    verified: false,
    coverage: undefined,
  });
  const next = mergeCandidate(empty, empty, proposal(d), {
    preset: { id: "sample", ...d.template_snapshot },
    origin: "sample",
  });
  assert.equal(next.next.rows.length, 5);
  assert.equal(next.next.binding.template_id, "sample");
  assert.equal(next.next.rows[0].fields.order_no.value, "0007");
  assert.equal(restoreUndo(next.next, next.undo).template_snapshot, null);
});
test("AC18 column drag keeps field keys and precision; no sample values in saved rules", () => {
  const tpl = fixture("records_5x2").template,
    region = tpl.regions[0];
  const hint = {
    structure: "records",
    header_index: 0,
    line_height: 0.152,
    needs_confirmation: true,
    estimated_rows: 5,
    bands: [
      { text: "订单号 下单时间 数量金额", bbox: [0.03, 0.07, 0.7, 0.19] },
      { text: "0007 2026-12-15", bbox: [0.03, 0.22, 0.72, 0.32] },
    ],
    columns: region.columns.map((c, i) => ({
      title: region.header[i],
      type: tpl.row_schema[i].type,
      left: c.x[0],
      right: c.x[1],
      center: c.header_center,
    })),
  };
  const draft = gridFromHint(hint, [0, 0, 1, 1], 1, 600, 250, "zh");
  const moved = moveLine(draft, 2, 0.62);
  const t = templateFromGrid(moved);
  assert.equal(t.row_schema.length, 4);
  assert.equal(t.regions[0].columns[2].x[1], 0.62);
  assert.equal(t.regions[0].columns[3].x[0], 0.62);
  assert.equal(t.regions[0].columns[3].key, draft.columns[3].key);
  assert.ok(!JSON.stringify(t).includes("0007"));
  assert.ok(!JSON.stringify(t).includes("2026-12"));
  assert.equal(t.regions[0].page_rule, "each");
  assert.equal(t.regions[0].end_y, undefined);
});
test("AC23 manual merge and split retain exact evidence and one undo", () => {
  const [base] = samples("records_5x2");
  const row = base.rows[1];
  const split = transition(base, { type: "split", row_id: row.row_id, keys: ["amount"] });
  assert.equal(split.next.rows.length, 6);
  assert.equal(split.next.rows[1].fields.amount.value, null);
  assert.deepEqual(split.next.rows[2].fields.amount.citations, row.fields.amount.citations);
  const joined = transition(split.next, { type: "join", row_id: split.next.rows[2].row_id });
  assert.equal(joined.next.rows.length, 5);
  assert.equal(joined.next.rows[1].fields.amount.value, 399);
  assert.equal(restoreUndo(joined.next, joined.undo).rows.length, 6);
  assert.throws(() => transition(base, { type: "join", row_id: row.row_id }), /ROW_CONFLICT/);
});

test("AC21 explicit exclusion masks a retained or blocked value and a new correction removes the mask", () => {
  const [d] = samples("records_5x2"),
    p = proposal(d);
  const target = { key: "amount", row_id: d.rows[3].row_id };
  p.rows[3].fields.amount = { state: "blocked", issues: ["COLUMN_CONFLICT"], value: null };
  p.issues = [
    { code: "COLUMN_CONFLICT", key: "amount", candidate_id: "p3", severity: "block", issue_id: "c" },
  ];
  p.partial = true;
  const conflict = mergeCandidate(d, d, p, { allowPartial: true }).next;
  const exempt = transition(conflict, { type: "exclude", issue_id: "c", reason: "原单模糊" }).next;
  assert.equal(blockers(exempt).length, 0);
  assert.equal(exempt.rows[3].fields.amount.value, 399);
  assert.equal(JSON.parse(localExport([exempt], opts)).documents[0].rows[3].fields.amount.value, null);
  const edited = transition(exempt, { ...target, type: "edit", value: 399 }).next;
  assert.equal(edited.coverage.exclusions.length, 0);
  assert.equal(JSON.parse(localExport([edited], opts)).documents[0].rows[3].fields.amount.value, 399);
  const blank = structuredClone(conflict);
  blank.rows[3].fields.amount.state = "blocked";
  blank.rows[3].fields.amount.issues = ["COLUMN_CONFLICT"];
  const omitted = transition(blank, { type: "exclude", issue_id: "c", reason: "无可用图像" }).next;
  assert.equal(blockers(omitted).length, 0);
});

test("AC10 adding detail to existing main data preserves the manual master fields, independent copy and undo", () => {
  const [master] = samples("master_0007"),
    p = proposal(master);
  const preset = { ...master.template_snapshot, id: "with_detail" };
  const t = {
    ...master.template_snapshot,
    structure: "single",
    regions: [],
    row_schema: [],
    row_key: [],
    checks: [],
  };
  const s = makeResult({ ...master, template_snapshot: t, rows: [], coverage: undefined });
  p.fields = {};
  const options = { preset, origin: "sample", carryMain: true };
  const accepted = mergeCandidate(s, s, p, options);
  assert.deepEqual(accepted.next.fields, s.fields);
  assert.equal(accepted.next.rows.length, 3);
  assert.equal(restoreUndo(accepted.next, accepted.undo).structure, "single");
  assert.throws(() =>
    mergeCandidate(s, s, p, { ...options, preset: { ...preset, schema: preset.schema.slice(1) } }),
  );
  assert.throws(() => mergeCandidate(master, master, p, options));
});
