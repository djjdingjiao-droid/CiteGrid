import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import {
  transition,
  restoreUndo,
  hasResult,
  isProtected,
  migrateSingle,
  decodeSnapshot,
  encodeSnapshot,
} from "../src/resultReducer.ts";
import { openResultStore } from "../src/resultStore.ts";
import { preflight, exportPayload, localExport } from "../src/exportV2.ts";
import {
  parseTemplateImport,
  serializeTemplateExport,
  parseFieldInput,
  saveSessionSnapshot,
} from "../src/fieldUtils.ts";
import { buildExportRequestPayload } from "../src/exportUtils.ts";
import { fixture, samples } from "./samples.mjs";
const opts = {
  format: "json",
  lang: "zh",
  includeCitations: false,
  verifiedOnly: false,
  allowPartial: false,
};
test("S4, S6 — IndexedDB round trip with stable IDs, edits, reorder, undo and export", async () => {
  const factory = new IDBFactory();
  const store = await openResultStore(factory);
  const docs = [...samples("records_5x2"), ...samples("master_0007"), ...samples("master_empty")];
  for (const d of docs) await store.commit(d, null);
  const c = docs[2];
  const addr = { row_id: "C1:r2", key: "amount" };
  const moved = transition(c, { type: "move", row_id: addr.row_id, to: 0 });
  await store.commit(moved.next, c.result_revision, { undo: moved.undo });
  const edit = transition(moved.next, { type: "edit", ...addr, value: 389 });
  assert.equal(edit.next.rows[0].fields.amount.original_value, 399);
  assert.ok(edit.next.issues.some((i) => i.code === "SUM_MISMATCH" && Number(i.difference) === 10));
  assert.equal(edit.next.verified, false);
  await store.commit(edit.next, moved.next.result_revision, { undo: edit.undo });
  store.close();
  const second = await openResultStore(factory);
  const saved = await second.load("S6");
  const after = saved.find((d) => d.doc_id === "C1");
  assert.ok(isProtected(after.rows[0].fields.amount));
  const restored = restoreUndo(after, await second.undo("S6", after.doc_id, after.undo.last));
  assert.equal(restored.rows[0].row_id, "C1:r2");
  assert.equal(restored.rows[0].fields.amount.value, 399);
  assert.deepEqual(restored.rows[0].fields.amount.citations, c.rows[1].fields.amount.citations);
  assert.ok(restored.result_revision > after.result_revision);
  assert.equal(restored.issues.filter((i) => i.code === "SUM_MISMATCH").length, 0);
  assert.equal(preflight([restored], opts).rowCount, 3);
  const b = saved.filter((d) => d.structure === "records");
  assert.equal(preflight(b, opts).rowCount, 10);
  assert.equal(preflight(b, { ...opts, verifiedOnly: true }).rowCount, 5);
  const parsed = JSON.parse(localExport(b, opts));
  assert.equal(
    parsed.documents.flatMap((d) => d.rows).reduce((n, r) => n + r.fields.amount.value, 0),
    1852,
  );
  assert.equal(parsed.documents[0].rows[2].fields.qty.value, null);
  assert.equal(parsed.documents[1].rows[0].fields.order_no.value, "0007");
  assert.ok(!JSON.stringify(parsed).includes("bbox"));
  assert.equal(exportPayload(b, opts).documents.length, 2);
  assert.throws(() => exportPayload(saved, opts));
  const empty = saved.find((d) => d.doc_id === "C0");
  assert.ok(hasResult(empty));
  assert.match(localExport([empty], { ...opts, format: "csv" }), /,empty,0008,0,/);
  assert.throws(() => decodeSnapshot(fixture("corrupt_snapshot")));
  assert.throws(() => restoreUndo(restored, edit.undo), /CONFLICT/);
  second.close();
});

test("S1 — v1 import retains bilingual labels, pre-fingerprint snapshots, IDs and manual history", () => {
  const t = parseTemplateImport(JSON.stringify(fixture("single_legacy")));
  assert.equal(t.schema[0].label_en, "Order ID");
  const legacy = fixture("mixed_session");
  const snap = legacy.docs[0];
  const ref = snap.fields.order_no.citations[0];
  const live = { blocks: [{ ...ref, text: "0001" }], pages: [{ page: 1 }], page_count: 1 };
  const r = migrateSingle(legacy.session_id, snap, live, { ...t, id: snap.template_id }, 0);
  assert.equal(r.verified, true);
  assert.equal(r.fields.order_no.original_value, "0001");
  assert.equal(r.fields.order_no.citations[0].source, "native");
  assert.equal(r.fields.tags.state, "pending");
  assert.ok(isProtected(r.fields.order_no));
  assert.equal(migrateSingle(legacy.session_id, snap, { ...live, blocks: [] }, t, 0).verified, false);
  assert.ok(
    !JSON.stringify(encodeSnapshot({ ...r, blocks: live.blocks, api_key: "bad-key" })).includes("bad-key"),
  );
});

test("S6 — writers compare against the persisted revision, not an in-memory copy", async () => {
  const idb = new IDBFactory();
  const a = await openResultStore(idb),
    b = await openResultStore(idb);
  const [d] = samples("records_5x2");
  await a.commit(d, null);
  const change = (value) => transition(d, { type: "edit", row_id: "B1:r1", key: "qty", value });
  const results = await Promise.allSettled([
    a.commit(change(1).next, d.result_revision),
    b.commit(change(2).next, d.result_revision),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(String(results.find((r) => r.status === "rejected").reason), /REVISION_CONFLICT/);
  await assert.rejects(a.commit(change(3).next, null), /REVISION_CONFLICT/);
  assert.equal((await a.load("S6"))[0].rows[0].fields.qty.value, 1);
  a.close();
  b.close();
});

test("S4 — v2 template has no business values, row definitions cannot go through v1", () => {
  const [d] = samples("records_5x2");
  const { content } = serializeTemplateExport({
    ...d.template_snapshot,
    api_key: "bad-key",
    sample_value: "secret",
  });
  assert.equal(JSON.parse(content).version, 2);
  assert.doesNotMatch(content, /bad-key|secret/);
  const template = parseTemplateImport(content);
  assert.deepEqual(template.row_key, ["order_no"]);
  assert.equal(template.schema.length, 0);
  const bad = JSON.parse(content);
  bad.template.regions[0].columns[2].x[0] = 0.1;
  assert.throws(() => parseTemplateImport(JSON.stringify(bad)));
  assert.throws(() => buildExportRequestPayload([d], [], opts), /INCOMPATIBLE_STRUCTURE/);
  assert.throws(() => saveSessionSnapshot("S6", "t", d.doc_id, [d]), /INCOMPATIBLE_STRUCTURE/);
  for (const s of ["10 20", "10 20.00", "1,23"]) assert.equal(typeof parseFieldInput(s, "Number"), "string");
});

test("manual rows require their required cells and never recycle deleted identities", () => {
  const [d] = samples("records_5x2");
  const added = transition(d, { type: "add" }).next;
  const r = added.rows.at(-1);
  assert.ok(r.fields.amount.issues.includes("REQUIRED_MISSING"));
  assert.equal(r.fields.qty.needs_review, false);
  const removed = transition(added, { type: "remove", row_id: r.row_id }).next;
  const readded = transition(removed, { type: "add" }).next;
  assert.notEqual(readded.rows.at(-1).row_id, r.row_id);
  assert.equal(readded.deleted_rows[r.row_id], removed.result_revision);
});

test("storage failure rolls back result, history and receipt, deletion prevents resurrection", async (t) => {
  const { IDBObjectStore } = await import("fake-indexeddb");
  const s = await openResultStore(new IDBFactory());
  const [d] = samples("master_0007");
  await s.commit(d, null);
  const { next, undo } = transition(d, { type: "edit", row_id: "C1:r2", key: "amount", value: 389 });
  const pending = {
    session_id: "S6",
    doc_id: "C1",
    request_id: "j",
    operation: "extract",
    status: "pending",
    base_revision: d.base_revision,
    result_revision: d.result_revision,
  };
  await s.claim(pending, d);
  const original = IDBObjectStore.prototype.put;
  const fail = t.mock.method(IDBObjectStore.prototype, "put", function (...args) {
    if (this.name === "results_v2") throw new DOMException("storage full", "QuotaExceededError");
    return original.apply(this, args);
  });
  const job = { ...pending, status: "applied" };
  await assert.rejects(s.commit(next, d.result_revision, { undo, job }), { name: "QuotaExceededError" });
  fail.mock.restore();
  assert.equal((await s.load("S6"))[0].rows[1].fields.amount.value, 399);
  assert.equal(await s.undo("S6", "C1", undo.id), undefined);
  assert.deepEqual(
    (await s.jobs("S6")).map((j) => j.status),
    ["pending"],
  );
  await s.remove("S6", "C1", d.result_revision);
  await assert.rejects(s.commit(next, null), /REVISION_CONFLICT/);
  assert.deepEqual(await s.load("S6"), []);
  s.close();
});

test("export preview counts the filtered fields and the actual sheet widths", () => {
  const b = samples("records_5x2");
  const c = samples("master_0007");
  const filtered = preflight(
    b.map((d) => ({ ...d, verified: false })),
    { ...opts, verifiedOnly: true },
  );
  assert.equal(filtered.valid, false);
  assert.equal(filtered.columns, 0);
  assert.equal(preflight(b, { ...opts, includeCitations: true }).columns, 4);
  assert.equal(preflight(b, { ...opts, format: "csv", includeCitations: true }).columns, 27);
  const main = c[0].template_snapshot.schema.length;
  const detail = c[0].template_snapshot.row_schema.length;
  assert.equal(preflight(c, opts).columns, main + detail);
  assert.equal(preflight(c, { ...opts, format: "csv" }).columns, main + detail + 4);
  assert.deepEqual(preflight(c, { ...opts, format: "xlsx" }).sheetColumns, [main + 2, detail + 3]);
  assert.throws(() => preflight([...c, ...b], opts), /MIXED_TEMPLATES/);
});

test("preflight excludes unreachable pages, enforces version and row limits, disambiguates reserved CSV names", () => {
  const [one, two] = samples("records_5x2");
  const revised = {
    ...two,
    binding: { ...two.binding, template_revision: two.binding.template_revision + 1 },
  };
  assert.throws(() => preflight([one, revised], opts), /MIXED_TEMPLATES/);
  const bad = {
    ...two,
    coverage: { ...two.coverage, requested_pages: [1], completed_pages: [] },
    run_state: "partial",
  };
  assert.equal(preflight([bad], opts).valid, false);
  assert.equal(preflight([one, bad], opts).rowCount, 5);
  assert.equal(preflight([one, two], { ...opts, maxRows: 9 }).valid, false);
  assert.ok(preflight([one, two], { ...opts, maxRows: 5, verifiedOnly: true }).valid);
  assert.throws(() => localExport([one, two], { ...opts, maxRows: 9 }), /EXPORT_LIMIT_EXCEEDED/);
  const names = ["filename", "doc_id", "row_id", "filename (order_no)"];
  one.template_snapshot.row_schema.forEach((f, i) => (f.label = names[i]));
  const head = localExport([one], { ...opts, format: "csv", includeCitations: true })
    .replace(/^\uFEFF/, "")
    .split("\r\n")[0]
    .split(",");
  assert.equal(head.length, 27);
  assert.equal(new Set(head).size, 27);
  assert.equal(head[3], "filename (order_no)");
});
