/** S10. Only the IPC transport is specific to this test. Processing is done by the app. */
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { IDBFactory } from "fake-indexeddb";
import { imported } from "../src/documentV2.ts";
import { attachResult } from "../src/resultReducer.ts";
import { mergeCandidate } from "../src/rowAlignment.ts";
import { batchScope, planBatch } from "../src/batchScope.ts";
import { failedIds, previewTarget, runBatch, restoreBatch } from "../src/batchRunner.ts";
import { openResultStore } from "../src/resultStore.ts";
import { exportPayload } from "../src/exportV2.ts";

const replies = new Map();
const pipe = createInterface({ input: process.stdin });
pipe.on("line", (line) => {
  const { seq, data, error } = JSON.parse(line);
  const { resolve, reject } = replies.get(seq);
  replies.delete(seq);
  if (error) reject(new Error(error));
  else resolve(data);
});
let seq = 0;
const rpc = (action, args = {}) =>
  new Promise((resolve, reject) => {
    const n = ++seq;
    replies.set(n, { resolve, reject });
    process.stdout.write(JSON.stringify({ seq: n, action, ...args }) + "\n");
  });
const { wires, session_id, preset, sample, method } = await rpc("start");
const docs = wires.map((d) => imported(d, session_id));
const storeFactory = new IDBFactory();
let store = await openResultStore(storeFactory);
for (const d of docs) await store.commit(d, null);
const demo = mergeCandidate(docs[0], docs[0], sample, { preset, origin: "sample" });
docs[0] = attachResult(docs[0], demo.next, demo.undo);
await store.commit(docs[0], 1, { undo: demo.undo });
const signal = new AbortController().signal;
function round(plan) {
  return {
    get: (id) => docs.find((d) => d.doc_id === id),
    extract: async (base, request_id, intent) => {
      const { base_revision, doc_id, result_revision } = base;
      const record = {
        operation: "extract",
        session_id,
        request_id,
        doc_id,
        base_revision,
        result_revision,
        template_revision: 1,
        method,
        intent,
        status: "pending",
        batch_id: plan.batch_id,
      };
      await store.claim(record, base);
      const state = await rpc("extract", { request_id, doc_id, base_revision, intent });
      if (state.error) {
        await store.recordJob({ ...record, status: "failed" });
        throw new Error(state.error.code);
      }
      const job = { ...record, job_id: state.job_id, status: "staged" };
      await store.recordJob(job);
      return { base, candidate: state.result, expires: state.expires_at * 1000, job };
    },
    validate: async (t) => {
      const receipt = await rpc("check", { request_id: t.job.request_id });
      assert.equal(receipt.candidate, "staged");
      assert.equal(receipt.job_id, t.job.job_id);
    },
    commit: async (changes, t, batch) => {
      const { next, undo } = changes;
      await store.commit(next, t.base.result_revision, {
        undo,
        batchUndo: undo,
        job: { ...t.job, status: "applied" },
        batch,
      });
      const index = docs.findIndex((d) => d.doc_id === t.base.doc_id);
      docs[index] = attachResult(docs[index], next, undo);
    },
    release: (t) => rpc("release", { job_id: t.job.job_id }),
    record: (rec) => store.recordBatch(rec),
  };
}
async function run(ids) {
  const scope = batchScope(docs, new Set(ids), docs[0].doc_id, preset);
  const plan = planBatch(scope, preset, new Map(), 0, method);
  const io = round(plan);
  const preview = await previewTarget(plan, scope.selected[0], io, signal);
  assert.equal(io.get(preview.base.doc_id).binding.template_id, null);
  return runBatch(plan, preview, io, signal);
}
const first = await run([]);
assert.equal(first.length, 19);
assert.equal(first.filter((r) => r.status === "committed").length, 17);
assert.deepEqual(
  failedIds(first),
  docs.slice(-2).map((d) => d.doc_id),
);
assert.ok(docs.slice(-2).every((d) => !d.binding.template_id));
const second = await run(failedIds(first));
assert.deepEqual(
  second.map((r) => r.status),
  ["committed", "committed"],
);
store.close();
store = await openResultStore(storeFactory);
const saved = await store.load(session_id);
assert.equal(saved.length, 20);
assert.equal((await store.jobs(session_id)).filter((j) => j.status === "applied").length, 19);
assert.equal((await store.batches(session_id)).length, 21);
const rows = saved.flatMap((d) => d.rows);
assert.equal(new Set(rows.map((r) => r.row_id)).size, 100);
for (const d of saved) {
  assert.equal(d.binding.template_id, preset.id);
  if (d.doc_id === docs[0].doc_id) continue;
  const undo = await store.undo(session_id, d.doc_id, d.undo.batch);
  const prev = restoreBatch(d, undo).next;
  assert.equal(prev.binding.template_id, null);
  assert.equal(prev.run_state, "never");
}
await rpc("export", {
  payload: exportPayload(saved, {
    format: "xlsx",
    lang: "zh",
    includeCitations: false,
    verifiedOnly: false,
    allowPartial: false,
  }),
});
store.close();
pipe.close();
