import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { openResultStore } from "../src/resultStore.ts";
import { imported } from "../src/documentV2.ts";
import { capture, pickTransaction, pickText, fromClient, rotatePoint, rectangle } from "../src/selection.ts";
import { exportPayload, localExport } from "../src/exportV2.ts";

const { wire, target, expected, type } = JSON.parse(readFileSync(0, "utf8"));
const input = imported(wire, "S3"),
  idb = new IDBFactory();
let db = await openResultStore(idb);
await db.commit(input, null);
const [x, y, r, b] = target;
for (const angle of [0, 90, 180, 270]) {
  const rect = { left: -21.5, top: -1300, width: 450.5, height: 925.2 };
  const transform = (point) => {
    const [u, v] = rotatePoint(point, angle);
    return fromClient(rect, angle, rect.left + rect.width * u, rect.top + rect.height * v);
  };
  const selection = rectangle(transform([r, b]), transform([x, y]));
  assert.equal(pickText(wire.blocks, 1, selection).text, expected);
}
const created = pickTransaction(input, capture(input, 1, target), {
  field: { label: "Field", type, desc: "" },
  row_id: null,
  saveRule: true,
  text: expected,
});
await db.commit(created.next, input.result_revision, { undo: created.undo });
db.close();
db = await openResultStore(idb);
const [restored] = await db.load("S3");
assert.equal(restored.fields.field.value, type === "String" ? expected : Number(expected));
assert.equal(restored.fields.field.citations[0].text, expected);
const outputs = ["xlsx", "csv", "json"].map((format) => {
  const opts = { lang: "zh", format, includeCitations: true, verifiedOnly: false, allowPartial: false };
  return {
    payload: exportPayload([restored], opts),
    local: format === "xlsx" ? null : localExport([restored], opts),
  };
});
process.stdout.write(JSON.stringify(outputs));
db.close();
