// Present the installed CLI's OCR/extraction output to the real result and export reducers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { imported } from "../src/documentV2.ts";
import { mergeCandidate } from "../src/rowAlignment.ts";
import { exportPayload } from "../src/exportV2.ts";

const { doc, session, template, candidate } = JSON.parse(readFileSync(0, "utf8"));
const sample = imported(doc, session);
const { next } = mergeCandidate(sample, sample, candidate, {
  preset: { ...template, id: "check", template_revision: 1 },
  origin: "sample",
});
assert.equal(next.rows.length, 5);
assert.equal(next.rows[3].fields.qty.value, 20);
assert.equal(next.rows[3].fields.amount.value, 399);
assert.equal(next.rows[2].fields.qty.value, null);
process.stdout.write(
  JSON.stringify(
    exportPayload([next], {
      format: "xlsx",
      lang: "zh",
      includeCitations: true,
      verifiedOnly: false,
      allowPartial: false,
    }),
  ),
);
