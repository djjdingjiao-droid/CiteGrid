import test from "node:test";
import assert from "node:assert/strict";
import {
  applySchemaFieldEdits, diffRawSchemas, emptyFieldResult, formatCitationSummary,
  initExtractedFields, isFieldStale, loadSessionSnapshot, parseFieldInput, projectField,
  saveSessionSnapshot,
} from "../src/fieldUtils.ts";
import { buildExportRequestPayload } from "../src/exportUtils.ts";

const amount = {
  key: "amount", label: "总价", label_en: "Total", type: "Number",
  desc: "含税总价", desc_en: "Total including tax",
};
const field = { ...emptyFieldResult(), value: 12, not_found: false, edited: true };
const doc = {
  doc_id: "doc_1", filename: "test.pdf", template_id: "invoice", status: "extracted",
  verified: true, fields: { amount: field }, warnings: [], blocks: [{ text: "local only" }], pages: [],
};

test("a partial restore retains pending edits, excludes PDF blocks and ignores pending uploads", (t) => {
  const store = new Map();
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  });
  const storage = {
    getItem: (key) => store.get(key),
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  saveSessionSnapshot("session", "invoice", doc.doc_id, [doc, { ...doc, doc_id: "local_2" }]);
  const saved = loadSessionSnapshot();
  assert.equal(saved.docs.length, 1);
  assert.ok(!("blocks" in saved.docs[0]));
  saveSessionSnapshot("session", "invoice", null, [], saved.docs);
  assert.deepEqual(loadSessionSnapshot().docs[0].fields.amount, field);
  saveSessionSnapshot("session", "invoice", "doc_2", [{ ...doc, doc_id: "doc_2" }], saved.docs);
  assert.deepEqual(loadSessionSnapshot().docs.map((d) => d.doc_id), ["doc_2", "doc_1"]);
  saveSessionSnapshot("session", "invoice", null, []);
  assert.equal(loadSessionSnapshot(), null);
});

test("switching languages preserves the raw schema, changing instructions marks data stale", () => {
  const original = initExtractedFields({ amount: field }, [amount]).amount;
  const unchanged = applySchemaFieldEdits(amount, projectField(amount, "en"), "en");
  assert.equal(isFieldStale(original, unchanged), false);
  const changed = { ...unchanged, desc: "Net total" };
  assert.equal(isFieldStale(original, changed), true);
  assert.deepEqual(diffRawSchemas([amount], [changed]), { addedKeys: [], changedKeys: ["amount"] });
});

test("manual edits retain number, list and missing value semantics", () => {
  assert.equal(parseFieldInput("￥1,080.50", "Number"), 1080.5);
  assert.deepEqual(parseFieldInput("a；b; c", "List"), ["a", "b", "c"]);
  assert.equal(parseFieldInput(" ", "Number"), null);
  assert.equal(parseFieldInput("001", "String"), "001");
});

test("multi-page source labels preserve distinct block references", () => {
  const citations = [{ page: 2, block_id: "B9" }, { page: 1, block_id: "B1" }];
  assert.deepEqual(formatCitationSummary({ citations }), { pages: "P.1, P.2", blocks: "B9, B1", isMulti: true });
});

test("export includes corrections and verification state without sending PDF blocks", () => {
  const req = buildExportRequestPayload([doc], [amount], {
    format: "xlsx", lang: "zh", verifiedOnly: true, includeCitations: true,
  });
  assert.equal(req.documents[0].fields.amount.value, 12);
  assert.equal(req.documents[0].verified, true);
  assert.equal(req.verified_only, true);
  assert.equal(req.include_citations, true);
  assert.ok(!("blocks" in req.documents[0]));
});
