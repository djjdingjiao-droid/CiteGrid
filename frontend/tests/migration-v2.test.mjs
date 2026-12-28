import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import * as legacy from "../src/fieldUtils.ts";
import { openResultStore } from "../src/resultStore.ts";
import { samples } from "./samples.mjs";

function storage(t) {
  const map = new Map(),
    prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const api = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    setItem: (key, value) => map.set(key, value),
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => map.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { value: api, configurable: true });
  t.after(() =>
    prior ? Object.defineProperty(globalThis, "localStorage", prior) : delete globalThis.localStorage,
  );
  return api;
}

function pdf(id, value = "0007") {
  return {
    doc_id: id,
    filename: "invoice.pdf",
    template_id: "invoice",
    status: "extracted",
    fields: { number: { ...legacy.emptyFieldResult(), edited: true, not_found: false, value } },
    warnings: [],
    verified: true,
    blocks: [],
    pages: [],
  };
}
const key = legacy.SESSION_DOCS_STORAGE_KEY;

test("AC30 a legacy service restart cannot erase a different session or replace it with an empty queue", (t) => {
  const store = storage(t);
  legacy.saveSessionSnapshot("old", "invoice", "d1", [pdf("d1")]);
  const original = store.getItem(key);
  legacy.saveSessionSnapshot("new", "invoice", null, []);
  assert.equal(store.getItem(key), original);
  legacy.saveSessionSnapshot("new", "invoice", "d2", [pdf("d2", "0008")]);
  assert.equal(store.getItem(key), original);
  assert.equal(legacy.loadSessionSnapshot("new").docs[0].fields.number.value, "0008");
  assert.equal(legacy.loadSessionSnapshot("old").docs[0].fields.number.value, "0007");
  assert.equal(legacy.loadSessionSnapshot("missing"), null);
  assert.equal(legacy.readLegacySessions().length, 2);
  legacy.saveSessionSnapshot("new", "invoice", null, []);
  assert.equal(legacy.loadSessionSnapshot("new"), null);
  assert.equal(store.getItem(key), original);
});
test("AC15/30 corruption, unknown versions, nested v2 rows and write failures leave old bytes untouched", (t) => {
  const store = storage(t);
  for (const bad of [
    "{",
    JSON.stringify({ version: 3, session_id: "old", docs: [] }),
    JSON.stringify({ version: 1, session_id: "old", docs: [{ ...pdf("d1"), rows: [] }] }),
    JSON.stringify({ version: 1, session_id: "old", docs: [pdf("d1"), null] }),
  ]) {
    store.setItem(key, bad);
    assert.throws(() => legacy.saveSessionSnapshot("old", "invoice", null, []), /CORRUPT_SNAPSHOT/);
    assert.equal(store.getItem(key), bad);
  }
  store.removeItem(key);
  legacy.saveSessionSnapshot("old", "invoice", "d1", [pdf("d1")]);
  const original = store.getItem(key);
  store.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  assert.throws(() => legacy.saveSessionSnapshot("old", "invoice", "d1", [pdf("d1", "0009")]), /SAVE_FAILED/);
  assert.equal(store.getItem(key), original);
  store.setItem = () => {};
  assert.throws(() => legacy.saveSessionSnapshot("old", "invoice", "d1", [pdf("d1", "0009")]), /SAVE_FAILED/);
});
test("AC28 a recovered force request preserves the exact overwrite mode, never its credentials", async () => {
  const db = await openResultStore(new IDBFactory());
  const base = samples("records_5x2")[0];
  await db.commit(base, null);
  await db.claim(
    {
      session_id: base.session_id,
      doc_id: base.doc_id,
      operation: "extract",
      request_id: "recovery",
      apiKey: "discard",
      status: "dispatching",
      force: true,
      targets: [{ row_id: base.rows[2].row_id, key: "amount" }],
      base_revision: base.base_revision,
      result_revision: base.result_revision,
    },
    base,
  );
  const [job] = await db.jobs(base.session_id);
  assert.equal(job.force, true);
  assert.equal(job.apiKey, undefined);
  assert.equal(job.targets[0].row_id, base.rows[2].row_id);
  db.close();
});
test("AC15 deleted v2 records stay suppressed even if an identical old ID is still in localStorage", async () => {
  const db = await openResultStore(new IDBFactory());
  const base = samples("records_5x2")[0];
  await db.commit(base, null);
  await db.remove(base.session_id, base.doc_id, base.result_revision);
  const { results, unavailable } = await db.readAll();
  assert.deepEqual(results, []);
  assert.deepEqual(unavailable, [{ session_id: base.session_id, doc_id: base.doc_id }]);
  db.close();
});

test("AC30 legacy capabilities fail closed, a broken connection is never mistaken for v1", async () => {
  const { readCapabilities } = await import("../src/capabilities.ts");
  assert.equal(
    await readCapabilities(async () => {
      throw { status: 404 };
    }),
    null,
  );
  for (const error of [{ status: 500 }, new TypeError("offline"), { status: 403 }]) {
    await assert.rejects(
      readCapabilities(async () => {
        throw error;
      }),
      (e) => e === error,
    );
  }
  await assert.rejects(
    readCapabilities(async () => ({})),
    /INVALID_CAPABILITIES/,
  );
  const legacy = await readCapabilities(async () => ({
    protocol_versions: [1],
    features: { image_import: true, results_v2: true },
  }));
  assert.ok(!legacy?.features.image_import);
  const partial = await readCapabilities(async () => ({
    protocol_versions: [1, 2],
    features: { image_import: true, results_v2: "false", tables: true },
  }));
  assert.ok(!partial?.features.image_import && !partial?.features.tables);
  const caps = await readCapabilities(async () => ({
    protocol_versions: [1, 2],
    features: { results_v2: true, export_v2: true },
  }));
  assert.equal(caps.features.results_v2, true);
  assert.equal(caps.features.export_v2, true);
  assert.ok(!caps.features.image_import);
});
test("AC30 region and v2 metadata cannot go to either legacy exporter", async () => {
  const { buildExportRequestPayload, exportClientSide } = await import("../src/exportUtils.ts");
  for (const ext of [
    { rows: [] },
    { structure: "master_detail" },
    { binding: { template_id: "test" } },
    { template_snapshot: {} },
    { version: 2 },
    { fields: { number: { ...legacy.emptyFieldResult(), cell_revision: 2 } } },
  ]) {
    for (const fn of [buildExportRequestPayload, exportClientSide]) {
      assert.throws(
        () => fn([{ ...pdf("one"), ...ext }], [], { format: "json", lang: "zh" }),
        /INCOMPATIBLE_STRUCTURE/,
      );
    }
  }
});

test("AC30 malformed nested snapshots are quarantined by storage key and never mask healthy documents", async () => {
  const factory = new IDBFactory();
  const store = await openResultStore(factory);
  const [base] = samples("master_0007");
  await store.commit(base, null);
  const broken = [
    (d) => {
      delete d.coverage.requested_pages;
    },
    (d) => {
      d.rows[0].fields.amount.value = "399";
    },
    (d) => {
      d.rows[0].fields.amount.ocr_confidence = 2;
    },
    (d) => {
      d.rows[0].fields.qty.state = "unknown";
    },
    (d) => {
      d.undo = null;
    },
    (d) => {
      d.rows[0].source_refs = null;
    },
    (d) => {
      d.issues = [null];
    },
    (d) => {
      d.coverage.missing_ranges = [null];
    },
    (d) => {
      d.text_revision_by_page = null;
    },
    (d) => {
      d.rows[0].fields.qty.evidence_revision = NaN;
    },
    (d) => {
      d.verified = "no";
    },
    (d) => {
      d.binding.template_revision = -1;
    },
    (d) => {
      d.doc_id = "someone-else";
    },
  ];
  const raw = await new Promise((resolve, reject) => {
    const req = factory.open("citegrid_workspace");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = raw.transaction("results_v2", "readwrite");
  for (const [i, breakIt] of broken.entries()) {
    const sample = structuredClone(base);
    sample.doc_id = "bad" + i;
    breakIt(sample);
    tx.objectStore("results_v2").put(sample, ["S6", "bad" + i]);
  }
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = reject;
  });
  const copied = await store.readAll();
  assert.equal(copied.results.length, 1);
  assert.equal(copied.results[0].fields.order_no.value, "0007");
  assert.deepEqual(copied.invalid.sort(), broken.map((_, i) => "bad" + i).sort());
  assert.equal(copied.unavailable.length, broken.length);
  assert.equal(await store.revision("S6", "bad0"), base.result_revision);
  raw.close();
  store.close();
});

test("AC28 an edit remains undoable after later pages publish and the store reopens", async () => {
  const { transition, restoreUndo } = await import("../src/resultReducer.ts");
  const [d] = samples("master_0007");
  const { next, undo } = transition(d, { type: "edit", key: "order_no", row_id: null, value: "0012" });
  const factory = new IDBFactory();
  let db = await openResultStore(factory);
  await db.commit(d, null);
  await db.commit(next, d.result_revision, { undo });
  const later = {
    ...next,
    result_revision: next.result_revision + 2,
    base_revision: 3,
    text_revision_by_page: { 1: 1, 2: 1, 3: 1 },
  };
  const forward = {
    ...undo,
    after_revision: later.result_revision,
    before: { ...undo.before, base_revision: 3, text_revision_by_page: later.text_revision_by_page },
  };
  await db.commit(later, next.result_revision, { undo: forward });
  db.close();
  db = await openResultStore(factory);
  const recovered = await db.undo(d.session_id, d.doc_id, undo.id);
  assert.equal(restoreUndo(later, recovered).fields.order_no.value, "0007");
  db.close();
});

test("AC15 existing single-profile and five-slot stores preserve active model and non-active settings", (t) => {
  const db = storage(t);
  const original = { base_url: "http://localhost:11434/v1", model: "fixture-local", api_key: "" };
  db.setItem(legacy.LLM_CONFIG_STORAGE_KEY, JSON.stringify(original));
  const first = legacy.loadLlmProfilesStore();
  assert.equal(first.active_provider, "ollama");
  assert.deepEqual(legacy.getActiveLlmConfig(first), original);
  const custom = { base_url: "https://mock.invalid/v1", model: "fixture-custom", api_key: "test-token" };
  const changed = {
    ...first,
    config_revision: 23,
    profiles: { ...first.profiles, custom },
    active_provider: "custom",
  };
  legacy.saveLlmProfilesStore(changed);
  assert.deepEqual(legacy.loadLlmProfilesStore(), changed);
  assert.deepEqual(legacy.loadLlmConfig(), custom);
  const prior = db.setItem;
  db.setItem = (key, value) => {
    if (key === legacy.LLM_CONFIG_STORAGE_KEY) throw new Error("quota");
    prior(key, value);
  };
  assert.throws(
    () => legacy.saveLlmProfilesStore({ ...changed, active_provider: "ollama", config_revision: 24 }),
    /SAVE_FAILED/,
  );
  assert.deepEqual(legacy.loadLlmProfilesStore(), changed);
  assert.deepEqual(legacy.loadLlmConfig(), custom);
});
test("AC17 schema and template preferences report persistence failures and reject an unreadable existing version", (t) => {
  const db = storage(t);
  const template = {
    id: "custom_A",
    builtin: false,
    name: "试验",
    name_en: "Test",
    schema: [{ key: "id", type: "String", label: "编号", desc: "" }],
  };
  const fieldMap = { invoice: template.schema };
  const methods = [
    [legacy.saveCustomTemplates, legacy.CUSTOM_TEMPLATES_STORAGE_KEY, [template]],
    [legacy.saveCustomSchemas, legacy.CUSTOM_SCHEMAS_STORAGE_KEY, fieldMap],
  ];
  const write = db.setItem;
  for (const [save, key, value] of methods) {
    write(key, '{"version":20}');
    assert.throws(() => save(value), /CORRUPT_SNAPSHOT/);
    assert.equal(db.getItem(key), '{"version":20}');
    db.removeItem(key);
    db.setItem = () => {
      throw new Error("quota");
    };
    assert.throws(() => save(value), /SAVE_FAILED/);
    db.setItem = write;
    save(value);
  }
  assert.deepEqual(legacy.loadCustomSchemas(), fieldMap);
  assert.equal(legacy.loadCustomTemplates()[0].id, template.id);
});
