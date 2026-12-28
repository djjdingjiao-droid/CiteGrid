import test from "node:test";
import assert from "node:assert/strict";
import { importPlan, clipboardImages, sniffMime, refreshSource, mergePlan } from "../src/documentV2.ts";
import { samples } from "./samples.mjs";

test("S8 — choose/drop/paste are order-stable and image MIME is never guessed to be PDF", async () => {
  const png = new File([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], "image.jpg", {
    type: "image/jpeg",
  });
  const jpeg = new File([Uint8Array.from([255, 216, 255, 219])], "other.jpg", { type: "image/jpeg" });
  assert.equal(await sniffMime(png), "image/png");
  assert.equal(await sniffMime(jpeg), "image/jpeg");
  assert.equal(await sniffMime(new Blob(["text"])), "application/octet-stream");
  const pasted = await clipboardImages([png, png, jpeg], new Date(2026, 11, 1), 7, true);
  assert.deepEqual(
    pasted.map((f) => f.name),
    ["截图-20261201-007.png", "截图-20261201-008.jpg"],
  );
  const first = importPlan(pasted, 11);
  const second = importPlan([png], 13);
  assert.equal(first[0].import_batch_id, first[1].import_batch_id);
  assert.notEqual(first[0].import_batch_id, second[0].import_batch_id);
  assert.deepEqual(
    [...first, ...second].map((i) => i.queue_order),
    [11, 12, 13],
  );
  assert.deepEqual(
    [...first, ...second].map((i) => i.import_index),
    [0, 1, 0],
  );
  assert.equal(new Set([...first, ...second].map((i) => i.request_id)).size, 3);
});

test("S3 — a changed page cannot silently reattach a stale source", () => {
  const [s] = samples("master_0007");
  const old = s.rows[1].fields.amount;
  const source = old.citations[0];
  const wire = {
    doc_id: s.doc_id,
    filename: s.filename,
    status: "ready",
    kind: "image",
    revision: s.base_revision + 1,
    pages: [{ page: 1, status: "ready", text_revision: source.text_revision + 1 }],
    blocks: [],
    warnings: [],
  };
  const d = refreshSource(s, wire);
  const c = d.rows[1].fields.amount;
  assert.equal(c.value, 399);
  assert.deepEqual(c.citations, old.citations);
  assert.ok(c.issues.includes("SOURCE_CHANGED") && c.needs_review && !d.verified);
  const next = { ...source, text_revision: source.text_revision + 1, block_id: "next" };
  const rebound = refreshSource(s, { ...wire, blocks: [next] }, { block_map: { [source.block_id]: "next" } });
  assert.equal(rebound.rows[1].fields.amount.citations[0].block_id, "next");
  assert.equal(rebound.rows[1].fields.amount.evidence_revision, old.evidence_revision);
  assert.throws(() => refreshSource(s, { ...wire, doc_id: "other" }));
});

test("S6 — merging follows explicit page order, not active document or batch", () => {
  const docs = [
    { doc_id: "1", kind: "image", page_count: 1, base_revision: 2 },
    { doc_id: "2", kind: "image", page_count: 2, base_revision: 5 },
  ];
  const m = mergePlan(docs, ["2", "1"], "pair", 9);
  assert.deepEqual(
    m.sources.map((s) => [s.doc_id, s.revision, s.pages]),
    [
      ["2", 5, [1, 2]],
      ["1", 2, [1]],
    ],
  );
  assert.throws(() => mergePlan(docs, ["1", "3"], "gone", 10));
  assert.throws(() => mergePlan(docs, ["1", "1"], "duplicate", 11));
});

test("AC01 — native drop lists, file items, text drags and non-intercepted editing", async (t) => {
  const { hasDropFiles, droppedFiles, allowImagePaste } = await import("../src/documentV2.ts");
  const png = new File(["image"], "screenshot.png", { type: "image/png" });
  const pdf = new File(["%PDF-1.7"], "invoice.pdf", { type: "application/pdf" });
  const items = [png, pdf].map((f) => ({ kind: "file", getAsFile: () => f }));
  const data = { types: ["Files"], files: [png, pdf], items };
  assert.equal(hasDropFiles(data), true);
  assert.deepEqual(droppedFiles(data), [png, pdf]);
  assert.deepEqual(droppedFiles({ ...data, files: [] }), [png, pdf]);
  assert.equal(hasDropFiles({ types: ["text/uri-list"], files: [], items: [{ kind: "string" }] }), false);
  const Original = globalThis.Element;
  class Host {
    constructor(tag) {
      this.tag = tag;
    }
    closest(sel) {
      return sel.split(",").includes(this.tag) ? this : null;
    }
  }
  globalThis.Element = Host;
  t.after(() => {
    if (Original) globalThis.Element = Original;
    else delete globalThis.Element;
  });
  for (const tag of ["input", "textarea", "select", "[role=textbox]", "[role=dialog]"])
    assert.equal(allowImagePaste(new Host(tag), false, false), false);
  for (const flags of [
    [true, false],
    [false, true],
  ])
    assert.equal(allowImagePaste(new Host("div"), ...flags), false);
  assert.equal(allowImagePaste(new Host("div"), false, false), true);
});

test("a first-page selection survives only the initial publication of a different page", async () => {
  const { canPickPage, advancePick, capture } = await import("../src/selection.ts");
  const [s] = samples("master_0007");
  const pages = [
    { page: 1, status: "ready", text_revision: 1 },
    { page: 2, status: "running", text_revision: 0 },
  ];
  const d = { ...s, status: "parsed", pages, active_job_id: "read", text_revision_by_page: { 1: 1, 2: 0 } };
  assert.ok(canPickPage(d, 1));
  assert.equal(canPickPage(d, 2), false);
  const pick = capture(d, 1, [0, 0, 1, 1]);
  const wire = {
    doc_id: d.doc_id,
    filename: d.filename,
    status: "ready",
    kind: "pdf",
    revision: d.base_revision + 1,
    pages: [pages[0], { page: 2, status: "ready", text_revision: 1 }],
    blocks: [],
    warnings: [],
    page_count: 2,
  };
  const next = refreshSource(d, wire);
  assert.deepEqual(advancePick(pick, d, next), capture(next, 1, pick.box));
  assert.equal(advancePick(pick, d, { ...next, result_revision: next.result_revision + 1 }), pick);
  assert.equal(advancePick(pick, d, { ...next, text_revision_by_page: { 1: 2, 2: 1 } }), pick);
  assert.equal(advancePick(pick, { ...d, active_job_id: null }, next), pick);
});

test("initial OCR of page two keeps undo for my edit on already published page one", async () => {
  const { transition, attachResult, restoreUndo } = await import("../src/resultReducer.ts");
  const [s] = samples("records_5x2");
  const pages = [
    { page: 1, status: "ready", text_revision: 1 },
    { page: 2, status: "running", text_revision: 0 },
  ];
  const first = {
    ...s,
    status: "parsed",
    pages,
    active_job_id: "read",
    text_revision_by_page: { 1: 1, 2: 0 },
  };
  const action = transition(first, { type: "edit", key: "amount", row_id: first.rows[1].row_id, value: 389 });
  const d = attachResult(first, action.next, action.undo);
  const wire = {
    doc_id: d.doc_id,
    filename: d.filename,
    status: "ready",
    kind: "pdf",
    revision: d.base_revision + 1,
    pages: [pages[0], { page: 2, status: "ready", text_revision: 1 }],
    blocks: [],
    warnings: [],
    page_count: 2,
  };
  const next = refreshSource(d, wire);
  assert.equal(next.rows[1].fields.amount.value, 389);
  assert.ok(next.undoEntry);
  const reverted = restoreUndo(next, next.undoEntry);
  assert.equal(reverted.rows[1].fields.amount.value, 399);
  assert.equal(reverted.text_revision_by_page[2], 1);
  assert.equal(reverted.base_revision, wire.revision);
  assert.equal(refreshSource({ ...d, active_job_id: undefined }, wire).undoEntry, undefined);
});

test("AC01 — the window consumes one file drop, preserves text drops and resets after nesting or cancellation", async () => {
  const { bindFileDrop } = await import("../src/fileDrop.ts");
  const target = new EventTarget();
  const files = [new File(["image"], "shot.png", { type: "image/png" }), new File(["pdf"], "bill.pdf")];
  const hints = [],
    batches = [];
  const unbind = bindFileDrop(
    target,
    (f) => batches.push(f),
    (value) => hints.push(value),
  );
  const data = { types: ["Files"], files: [], items: [] };
  const fire = (name, dataTransfer = data) => {
    const event = new Event(name, { cancelable: true });
    Object.assign(event, { dataTransfer });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  for (const name of ["dragenter", "dragover", "drop"])
    assert.equal(fire(name, { types: ["text/plain"], files: [], items: [{ kind: "string" }] }), false);
  assert.equal(fire("dragenter"), true);
  assert.equal(fire("dragenter"), true);
  fire("dragleave", null);
  assert.equal(fire("dragover"), true);
  assert.equal(data.dropEffect, "copy");
  assert.deepEqual(hints, [true]);
  const transferred = [...files];
  assert.equal(
    fire("drop", {
      files: transferred,
      types: ["Files"],
      items: files.map((f) => ({ kind: "file", getAsFile: () => f })),
    }),
    true,
  );
  transferred.length = 0;
  fire("dragend");
  assert.deepEqual(batches, [files]);
  assert.deepEqual(hints, [true, false]);
  for (const cancel of ["blur", "dragend", "dragleave"]) {
    fire("dragenter");
    fire(cancel, null);
    assert.deepEqual(hints.slice(-2), [true, false]);
  }
  unbind();
  assert.equal(fire("drop", { files, types: ["Files"] }), false);
  assert.equal(batches.length, 1);
});

test("AC02 removing one source preserves another source's corrections and a separate combined document", async () => {
  const { IDBFactory } = await import("fake-indexeddb");
  const { openResultStore } = await import("../src/resultStore.ts");
  const { transition, makeResult } = await import("../src/resultReducer.ts");
  const factory = new IDBFactory();
  let db = await openResultStore(factory);
  const [a, b] = samples("records_5x2");
  const row_id = b.rows[3].row_id;
  const { next, undo } = transition(b, { type: "edit", key: "amount", row_id, value: 398 });
  await db.commit(a, null);
  await db.commit(b, null);
  await db.commit(next, b.result_revision, { undo });
  const grouped = makeResult({
    session_id: "S6",
    doc_id: "new",
    filename: "combined",
    source_doc_ids: [b.doc_id, a.doc_id],
    text_revision_by_page: { 1: 1, 2: 1 },
    template_snapshot: null,
  });
  await db.commit(grouped, null);
  await db.remove("S6", a.doc_id, a.result_revision);
  db.close();
  db = await openResultStore(factory);
  const docs = await db.load("S6");
  assert.equal(docs.length, 2);
  assert.deepEqual(docs.find((d) => d.doc_id === "new").source_doc_ids, [b.doc_id, a.doc_id]);
  const saved = docs.find((d) => d.doc_id === b.doc_id);
  assert.deepEqual(saved.rows[3], next.rows[3]);
  assert.equal(saved.rows[3].fields.amount.value, 398);
  assert.equal((await db.undo("S6", b.doc_id, undo.id)).before.rows[3].fields.amount.value, 399);
  db.close();
});
