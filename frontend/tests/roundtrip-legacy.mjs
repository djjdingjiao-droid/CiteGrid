// Consume the endpoint status and the PDF actually parsed by the 0.2.0 Wheel.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { readCapabilities } from "../src/capabilities.ts";
import { emptyFieldResult, parseTemplateImport, saveSessionSnapshot } from "../src/fieldUtils.ts";
import { buildExportRequestPayload, exportClientSide } from "../src/exportUtils.ts";
import { localExport } from "../src/exportV2.ts";
import { openResultStore } from "../src/resultStore.ts";
import { fixture, samples } from "./samples.mjs";
import { isExtended } from "../src/templateV2.ts";

const { status, pdf } = JSON.parse(readFileSync(0, "utf8"));
const factory = new IDBFactory();
let store = await openResultStore(factory);
const all = [...samples("records_5x2"), ...samples("master_0007")];
for (const d of all) await store.commit(d, null);
store.close();

const caps = await readCapabilities(async () => {
  throw { status };
});
assert.equal(caps, null);
store = await openResultStore(factory);
const saved = await store.load("S6");
const opts = { format: "json", lang: "zh", includeCitations: true, verifiedOnly: false };
for (const d of saved) {
  assert.ok(isExtended(d.template_snapshot));
  assert.throws(() => saveSessionSnapshot("old", "t", d.doc_id, [d]), /INCOMPATIBLE_STRUCTURE/);
  assert.throws(
    () => buildExportRequestPayload([d], d.template_snapshot.schema, opts),
    /INCOMPATIBLE_STRUCTURE/,
  );
  assert.throws(() => exportClientSide([d], d.template_snapshot.schema, opts), /INCOMPATIBLE_STRUCTURE/);
}
const backup = saved.map((d) => JSON.parse(localExport([d], opts)).documents[0]);
assert.deepEqual(backup.map((d) => d.rows.length).sort(), [3, 5, 5]);
assert.deepEqual(await store.load("S6"), saved);
store.close();

// Only a v1-compatible payload leaves the client.
const t = parseTemplateImport(JSON.stringify(fixture("single_legacy")));
assert.ok(!isExtended(t));
const fields = Object.fromEntries(
  t.schema.map(({ key }, i) => {
    const value = fixture("single_legacy").fields[i];
    return [key, { ...emptyFieldResult(), value, edited: true, not_found: false }];
  }),
);
const legacy = buildExportRequestPayload([{ ...pdf, fields, verified: true }], t.schema, opts);
process.stdout.write(JSON.stringify({ legacy, backup }));
