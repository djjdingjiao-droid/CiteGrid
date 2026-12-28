import test from "node:test";
import assert from "node:assert/strict";
import { modelArguments, modelLabel, nextConfigRevision, modelBudget } from "../src/smartRequest.ts";
import { recoverRequest } from "../src/requestRecovery.ts";
import { planBatch, batchScope } from "../src/batchScope.ts";
import { samples } from "./samples.mjs";

const config = {
  model: "local-test",
  api_key: "private",
  base_url: "http://127.0.0.1:9578/v1",
  secret_key: "ocr-only",
};
test("a fixed run cannot send a model credential even when the profile exists", () => {
  assert.deepEqual(modelArguments("fixed", config, 123, 2), {});
  assert.throws(() => modelArguments("smart", undefined, 1, 1), /LLM_CONFIG/);
  const args = modelArguments("smart", config, 30, 1);
  assert.equal(args.provider_config_revision, 30);
  assert.deepEqual(Object.keys(args.llm_config).sort(), ["api_key", "base_url", "model"]);
  assert.equal(args.request_budget, modelBudget(1));
  assert.equal(modelLabel(config), "local-test · 127.0.0.1:9578");
  assert.throws(
    () =>
      modelArguments("smart", { ...config, base_url: "https://secret@host.example/path?api_key=x" }, 30, 1),
    /LLM_CONFIG/,
  );
  const old = { version: 1, active_provider: "ollama", profiles: { ollama: config }, config_revision: 100 };
  assert.equal(nextConfigRevision(old, "ollama", config), 100);
  assert.ok(nextConfigRevision(old, "ollama", { ...config, api_key: "different" }) > 100);
  assert.ok(nextConfigRevision(old, "custom", config) > 100);
});
test("a temporary method choice changes neither the saved template nor the document binding", () => {
  const d = samples("records_5x2")[0];
  const preset = {
    ...d.template_snapshot,
    id: d.binding.template_id,
    template_revision: d.binding.template_revision,
  };
  const target = {
    ...d,
    doc_id: "target",
    fields: {},
    rows: [],
    verified: false,
    run_state: "never",
    pages: [{}],
    base_revision: 1,
    status: "parsed",
    sourceStatus: "ready",
    binding: { template_id: null, origin: "none", template_revision: 0 },
  };
  const plan = planBatch(
    batchScope([target], new Set(["target"]), null, preset),
    preset,
    new Map(),
    11,
    "smart",
  );
  assert.equal(plan.method, "smart");
  assert.equal(plan.template_snapshot.default_method, "fixed");
  assert.equal(target.binding.template_id, null);
  assert.equal(plan.provider_config_revision, 11);
});
test("a receipt from a previous configuration is comparison only", async () => {
  const d = samples("records_5x2")[0];
  const job = {
    session_id: d.session_id,
    request_id: "id",
    doc_id: d.doc_id,
    operation: "extract",
    status: "unknown",
    method: "smart",
    template_revision: 1,
    base_revision: d.base_revision,
    result_revision: d.result_revision,
    template_fingerprint: "valid",
    provider_config_revision: 22,
  };
  const reader = {
    lookup: async () => ({ operation: "extract", job_id: "j", doc_id: d.doc_id }),
    inspect: async () => ({
      job_id: "j",
      doc_id: d.doc_id,
      operation: "extract",
      status: "succeeded",
      candidate: "staged",
      expires_at: Date.now() / 1000 + 60,
      result: { doc_id: d.doc_id, method: "smart", base_revision: d.base_revision, template_revision: 1 },
    }),
  };
  assert.equal((await recoverRequest(job, d, "valid", reader, 22)).status, "staged");
  assert.equal((await recoverRequest(job, d, "valid", reader, 23)).status, "stale");
});

import { partitionDraft, designView } from "../src/schemaDesign.ts";
test("draft preview is independent from saved template levels and is capped at three", () => {
  const t = samples("records_5x2")[0].template_snapshot;
  const design = {
    ...t,
    structure: "master_detail",
    schema: [{ key: "total", label: "Total", type: "Number", desc: "" }],
  };
  const view = designView(
    { template_draft: design, reasons: [], warnings: [], sample_rows: Array(5).fill({ order_no: "0007" }) },
    "local",
    10,
  );
  assert.equal(view.preview.length, 3);
  const fields = view.fields.map(({ key }) => ({ key, detail: view.detail.includes(key) }));
  const split = partitionDraft(fields, view.structure);
  assert.deepEqual(
    split.schema.map((f) => f.key),
    ["total"],
  );
  assert.deepEqual(
    split.row_schema.map((f) => f.key),
    t.row_schema.map((f) => f.key),
  );
  assert.throws(() => partitionDraft(split.row_schema, "master_detail"), /LEVEL_REQUIRED/);
  assert.equal(partitionDraft(fields, "single").row_schema.length, 0);
  assert.equal(partitionDraft(fields, "records").schema.length, 0);
});

import { makeResult, blockers, transition } from "../src/resultReducer.ts";
import { mergeCandidate } from "../src/rowAlignment.ts";
function single() {
  const schema = [
    { key: "code", label: "Code", type: "String", desc: "" },
    { key: "note", label: "Note", type: "String", desc: "" },
  ];
  return makeResult({
    doc_id: "A",
    session_id: "test",
    filename: "a.pdf",
    template_snapshot: { name: "A", schema },
    template_id: "one",
    text_revision_by_page: { 1: 1 },
    base_revision: 1,
  });
}
function candidate(base) {
  return {
    doc_id: base.doc_id,
    base_revision: 1,
    template_revision: 1,
    method: "smart",
    partial: false,
    rows: [],
    fields: { code: { value: "0007", model_confidence: 0.98, citations: [{ page: 1, block_id: "B1" }] } },
    issues: [],
    warnings: [],
    coverage: { ...base.coverage, completed_pages: [1], missing_ranges: [] },
  };
}
test("AC11 A first single-cell extraction and retry resolve only the requested coverage", () => {
  const base = single();
  const options = { incremental: true, keys: ["code"] };
  const c = candidate(base);
  const { next } = mergeCandidate(base, base, c, options);
  assert.deepEqual(blockers(next), []);
  assert.equal(next.fields.note.state, "pending");
  const lost = {
    ...base,
    run_state: "partial",
    issues: ["code", "note"].map((key) => ({
      key,
      page: 1,
      severity: "block",
      issue_id: key,
      code: "PARTIAL_COVERAGE",
    })),
    coverage: {
      ...base.coverage,
      missing_ranges: ["code", "note"].map((key) => ({ page: 1, key, reason: "PARTIAL_COVERAGE" })),
    },
  };
  const retried = mergeCandidate(lost, lost, c, options).next;
  assert.deepEqual(
    retried.coverage.missing_ranges.map((g) => g.key),
    ["note"],
  );
  assert.equal(retried.run_state, "partial");
  assert.equal(retried.issues[0].key, "note");
  assert.equal(retried.issues.length, 1);
  const complete = mergeCandidate(
    retried,
    retried,
    { ...c, fields: { note: { value: null } } },
    { incremental: true, keys: ["note"] },
  ).next;
  assert.deepEqual(blockers(complete), []);
});
test("AC11 new manual edits win against an already authorized forced update", () => {
  const base = single();
  const manual = transition(base, { type: "edit", key: "code", row_id: null, value: "my value" }).next;
  const { next, protectedCount, written } = mergeCandidate(manual, base, candidate(base), {
    incremental: true,
    force: true,
    keys: ["code"],
  });
  assert.equal(next.fields.code.value, "my value");
  assert.equal(protectedCount, 1);
  assert.equal(written, 0);
});
test("A queue honors explicit checks and never promotes images or stale selections to legacy requests", async () => {
  const { directQueue } = await import("../src/incremental.ts");
  const a = { ...single(), status: "parsed", kind: "pdf", pages: [{}], sourceStatus: "ready" };
  const b = { ...a, doc_id: "b", kind: "image" };
  const c = { ...b, doc_id: "c", sourceStatus: "partial" };
  const d = { ...b, doc_id: "d", active_job_id: "ocr" };
  const queue = [a, b, c, d];
  assert.deepEqual(directQueue(queue, new Set(["b"]), true), ["b"]);
  assert.deepEqual(directQueue(queue, new Set(["removed"]), true), []);
  assert.deepEqual(directQueue(queue, new Set(), true), ["A", "b"]);
  assert.deepEqual(directQueue(queue, new Set(), false), []);
  assert.deepEqual(directQueue([{ doc_id: "legacy", pages: [{}], status: "parsed" }], new Set(), false), [
    "legacy",
  ]);
});

test("AC11 protected-only previews are disabled before requesting any model", async () => {
  const { allowedTargets } = await import("../src/incremental.ts");
  const a = single();
  const doc = transition(a, { type: "edit", key: "code", row_id: null, value: "0007" }).next;
  const target = { key: "code", scope: "document", row_id: null };
  assert.deepEqual(allowedTargets(doc, [target], false), []);
  assert.deepEqual(allowedTargets(doc, [target], true), [target]);
  const b = samples("records_5x2")[0];
  const edited = transition(b, { type: "edit", key: "amount", row_id: b.rows[1].row_id, value: 389 }).next;
  const amount = { key: "amount", scope: "row", row_id: null };
  assert.deepEqual(
    allowedTargets(edited, [amount], false).map((t) => t.row_id),
    b.rows.filter((r) => r.order !== 2).map((r) => r.row_id),
  );
  assert.deepEqual(allowedTargets(edited, [amount], true), [amount]);
});
