import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { capture, pickText } from "../src/selection.ts";
import { localExport } from "../src/exportV2.ts";
import { transition, restoreUndo } from "../src/resultReducer.ts";
import { moveLine, templateFromGrid } from "../src/tableDraft.ts";
import { fixture } from "./samples.mjs";

test("AC16 preloaded screenshot matches the independent annotations and can be edited and exported locally", async () => {
  const { ordersDemo } = await import("../src/data/demoOrders.ts");
  const { doc, file } = ordersDemo();
  const s = fixture("records_5x2");
  const png = readFileSync(new URL("../public/demo/" + file, import.meta.url));
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], s.size);
  const t = doc.template_snapshot;
  assert.deepEqual(
    doc.rows.map((row) => t.row_schema.map((f) => row.fields[f.key].value)),
    s.rows,
  );
  assert.equal(pickText(doc.blocks, 1, [0.021, 0.21, 0.135, 0.32]).text, "0007");
  assert.equal(pickText(doc.blocks, 1, [0.627, 0.674, 0.78, 0.79]).text, "399.00");
  assert.notEqual(
    doc.rows[1].fields.amount.citations[0].block_id,
    doc.rows[3].fields.amount.citations[0].block_id,
  );
  const edit = transition(doc, { type: "edit", row_id: doc.rows[1].row_id, key: "amount", value: 389 });
  const result = JSON.parse(
    localExport([edit.next], { lang: "zh", format: "json", includeCitations: false }),
  );
  assert.equal(result.documents[0].rows[1].fields.amount.value, 389);
  assert.equal(result.documents[0].rows[3].fields.amount.value, 399);
  assert.ok(!JSON.stringify(result).includes("block_id"));
  const csv = localExport([restoreUndo(edit.next, edit.undo)], {
    lang: "en",
    format: "csv",
    includeCitations: false,
  });
  assert.equal(csv.trim().split("\n").length, 6);
  assert.match(csv, /Order ID,Order time,Quantity,Amount/);
  assert.match(csv, /0007,/);
});

test("AC16 real selection and column edits work without any API, no joining a number across dividers", async () => {
  const { ordersDemo, demoGrid, demoTable } = await import("../src/data/demoOrders.ts");
  const { doc } = ordersDemo();
  const p = capture(doc, 1, [0.01, 0.04, 0.9, 0.967]);
  const g = demoGrid(doc, p, "zh");
  assert.equal(g.estimated, 5);
  assert.equal(g.columns.length, 4);
  const read = (grid) => demoTable(doc, p, grid, templateFromGrid(grid));
  const result = read(g);
  assert.equal(result.rows.length, 5);
  assert.equal(result.rows[2].fields.column_3.value, null);
  assert.equal(
    result.rows.reduce((s, r) => s + r.fields.column_4.value, 0),
    926,
  );
  assert.throws(() => read(moveLine(g, 2, 0.65)), /COLUMN_CONFLICT/);
  const rows = read({ ...g, endIndex: 3 });
  assert.equal(rows.rows.length, 3);
  const subset = capture(doc, 1, [0.515, 0.054, 0.78, 0.96]);
  const quantity = demoGrid(doc, subset, "en");
  assert.equal(quantity.columns.length, 2);
  const subsetResult = demoTable(doc, subset, quantity, templateFromGrid(quantity));
  assert.equal(subsetResult.rows[3].fields.column_2.value, 399);
  assert.throws(() => demoGrid(doc, capture(doc, 1, [0.8, 0.1, 1, 0.9]), "zh"), /NO_TEXT_LAYER/);
});
