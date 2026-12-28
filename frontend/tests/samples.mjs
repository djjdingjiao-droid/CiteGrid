import { readFileSync } from "node:fs";
import { makeResult } from "../src/resultReducer.ts";
export const fixture = (name) =>
  JSON.parse(readFileSync(new URL("../../tests/fixtures/v03/" + name + ".json", import.meta.url)));
const opts = {
  format: "json",
  lang: "zh",
  includeCitations: false,
  verifiedOnly: false,
  allowPartial: false,
};
export function samples(name) {
  const s = fixture(name);
  const template = s.template || fixture(s.template_ref).template;
  const cells = (defs, values, i) =>
    Object.fromEntries(
      defs.map(({ key }, j) => [
        key,
        {
          value: values[j],
          origin: "fixed",
          state: values[j] === null ? "not_found" : "present",
          citations:
            values[j] === null
              ? []
              : [
                  {
                    block_id: "B" + i + "-" + j,
                    page: 1,
                    text_revision: 1,
                    bbox: [0.2 * j, 0.1 * i, 0.2 * j + 0.1, 0.1 * i + 0.08],
                    source: "native",
                  },
                ],
          model_confidence: null,
          ocr_confidence: null,
          evidence_status: "matched",
          issues: [],
        },
      ]),
    );
  return s.ids.map((doc_id, index) =>
    makeResult({
      doc_id,
      session_id: "S6",
      filename: doc_id + ".png",
      queue_order: index,
      base_revision: 1,
      text_revision_by_page: { 1: 1 },
      template_id: name,
      template_snapshot: template,
      verified: index === 0,
      fields: cells(template.schema, s.fields, 0),
      rows: s.rows.map((values, i) => ({
        row_id: doc_id + ":r" + (i + 1),
        fields: cells(template.row_schema, values, i + 1),
      })),
      run_state: "complete",
    }),
  );
}
