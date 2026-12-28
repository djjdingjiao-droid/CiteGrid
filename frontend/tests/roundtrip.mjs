import { IDBFactory } from "fake-indexeddb";
import { samples } from "./samples.mjs";
import { openResultStore } from "../src/resultStore.ts";
import { restoreUndo, transition } from "../src/resultReducer.ts";
import { exportPayload, localExport } from "../src/exportV2.ts";

const idb = new IDBFactory();
let store = await openResultStore(idb);
const all = [...samples("records_5x2"), ...samples("master_0007"), ...samples("master_empty")];
for (const d of all) {
  await store.commit(d, null);
  if (!d.rows.length) continue;
  const moved = transition(d, { type: "move", row_id: d.rows[1].row_id, to: 0 });
  await store.commit(moved.next, d.result_revision, { undo: moved.undo });
  const edit = transition(moved.next, { type: "edit", row_id: d.rows[1].row_id, key: "amount", value: 389 });
  await store.commit(edit.next, moved.next.result_revision, { undo: edit.undo });
}
store.close();
store = await openResultStore(idb);
for (const d of await store.load("S6")) {
  if (!d.undo.last) continue;
  const restored = restoreUndo(d, await store.undo("S6", d.doc_id, d.undo.last));
  await store.commit(restored, d.result_revision);
}
const saved = await store.load("S6");
const results = [];
for (const template of ["records_5x2", "master_0007", "master_empty"]) {
  const docs = saved.filter((d) => d.binding.template_id === template);
  for (const format of ["json", "xlsx", "csv"])
    for (const includeCitations of [true, false]) {
      const options = { format, lang: "zh", includeCitations, verifiedOnly: false, allowPartial: false };
      results.push({
        template,
        payload: exportPayload(docs, options),
        local: format !== "xlsx" ? localExport(docs, options) : null,
      });
    }
}
process.stdout.write(JSON.stringify(results));
store.close();
