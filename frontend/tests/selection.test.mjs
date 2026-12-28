import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fromClient,
  rotatePoint,
  rectangle,
  editRect,
  pickText,
  pickTransaction,
  capture,
} from "../src/selection.ts";
import { makeResult, restoreUndo, cellAt, transition } from "../src/resultReducer.ts";

test("S3 zoom, scrolling, reverse drags and clockwise quarter turns", () => {
  for (const angle of [0, 90, 180, 270])
    for (const width of [327, 920, 1850.5]) {
      const height = width * 2.5;
      const rect = { left: -78.5, top: -1234, width, height };
      for (const p of [
        [0.17, 0.09],
        [0, 0],
        [1, 1],
        [0.8, 0.45],
      ]) {
        const [u, v] = rotatePoint(p, angle);
        const back = fromClient(rect, angle, rect.left + width * u, rect.top + height * v);
        assert.ok(back.every((n, i) => Math.abs(n - p[i]) < 1e-10));
      }
      assert.deepEqual(rectangle([0.9, 0.6], [-0.1, 0.1]), [0, 0.1, 0.9, 0.6]);
      assert.deepEqual(editRect([0.4, 0.25, 0.9, 0.75], "move", [0.8, -0.9]), [0.5, 0, 1, 0.5]);
      assert.deepEqual(editRect([0.4, 0.25, 0.9, 0.75], "nw", [-1, -0.25]), [0, 0, 0.9, 0.75]);
    }
});
const native = {
  source: "native",
  block_id: "p",
  text_revision: 1,
  page: 1,
  text: "维😀: 19.50",
  bbox: [0, 0.2, 0.9, 0.3],
  chars: Array.from({ length: 9 }, (_, i) => [i / 10, 0.2, (i + 1) / 10, 0.3]),
};
const ocr = {
  source: "local_ocr",
  block_id: "img",
  text_revision: 1,
  page: 1,
  text: "20399.00",
  bbox: [0.2, 0.4, 0.45, 0.5],
  quad: [
    [0.2, 0.4],
    [0.45, 0.4],
    [0.45, 0.5],
    [0.2, 0.5],
  ],
  ocr_confidence: 0.99998,
};
const ref = {
  source: "local_ocr",
  block_id: "id",
  text_revision: 1,
  page: 1,
  text: "0007",
  bbox: [0.02, 0.4, 0.15, 0.5],
  ocr_confidence: 0.91,
};
test("native partial glyphs use Unicode ranges. Cropped OCR never guesses a number", () => {
  const p = pickText([native], 1, [0.38, 0.19, 0.93, 0.33]);
  assert.equal(p.text, "19.50");
  assert.deepEqual(p.refs[0].span, [4, 9]);
  assert.deepEqual(p.refs[0].bbox, [0.4, 0.2, 0.9, 0.3]);
  const b = pickText([ocr], 1, [0.3, 0.3, 0.9, 0.65]);
  assert.equal(b.partial, true);
  assert.equal(b.text, "");
  assert.deepEqual(b.refs, []);
  const split = {
    ...ocr,
    words: [
      { text: "20", bbox: [0.2, 0.4, 0.285, 0.5] },
      { text: "399.00", bbox: [0.32, 0.4, 0.45, 0.5] },
    ],
  };
  assert.equal(pickText([split], 1, [0.3, 0.3, 0.9, 0.65]).text, "399.00");
  assert.equal(pickText([{ ...split, words: split.words.slice(1) }], 1, [0.3, 0.3, 0.9, 0.65]).text, "");
  assert.equal(pickText([ocr, native, ref], 1, [0, 0, 1, 1], ["id", "p"]).text, "维😀: 19.50\n0007");
  assert.equal(pickText([ocr, native, ref], 1, [0, 0, 1, 1]).text, "维😀: 19.50\n0007\t20399.00");
});
const doc = {
  ...makeResult({
    session_id: "a",
    doc_id: "image",
    template_snapshot: null,
    filename: "ids.png",
    text_revision_by_page: { 1: 1 },
    base_revision: 1,
  }),
  pages: [{ page: 1, width: 600, height: 250 }],
  blocks: [ref, native, ocr],
};
const box = [0.01, 0.38, 0.17, 0.52];
test("AC06 no key needed to make a draft, backfill, undo, or prevent stale submission", () => {
  const pick = capture(doc, 1, box);
  const create = {
    field: { label: "订单号", desc: "", type: "String" },
    row_id: null,
    saveRule: true,
    text: "0007",
  };
  const { next, undo, target } = pickTransaction(doc, pick, create);
  assert.equal(next.binding.origin, "sample");
  assert.equal(cellAt(next, target).value, "0007");
  assert.equal(cellAt(next, target).citations[0].block_id, "id");
  assert.equal(next.template_snapshot.regions[0].page_aspect, 2.4);
  assert.ok(!JSON.stringify(next.template_snapshot).includes("0007"));
  assert.equal(doc.template_snapshot, null);
  assert.equal(restoreUndo(next, undo).template_snapshot, null);
  for (const altered of [
    { result_revision: 7 },
    { base_revision: 8 },
    { doc_id: "another" },
    { text_revision_by_page: { 1: 7 } },
  ])
    assert.throws(() => pickTransaction({ ...doc, ...altered }, pick, create), /REVISION_CONFLICT/);
  const live = { ...doc, ...next };
  const edited = pickTransaction(live, capture(live, 1, [0.38, 0.19, 0.95, 0.34]), { target, text: "19.50" });
  assert.equal(cellAt(edited.next, target).value, "19.50");
  assert.equal(cellAt(edited.next, target).citations[0].block_id, "p");
  assert.deepEqual(
    cellAt(restoreUndo(edited.next, edited.undo), target).citations,
    cellAt(next, target).citations,
  );
  const manual = pickTransaction(live, capture(live, 1, [0.3, 0.3, 0.9, 0.65]), { target, text: "399.00" });
  assert.equal(cellAt(manual.next, target).citations[0].source, "manual_region");
  assert.equal(cellAt(manual.next, target).citations[0].block_id, null);
  assert.equal(cellAt(manual.next, target).evidence_status, "unverified");
});
test("old model evidence stays separate, stable row id, matched numeric text and undo", () => {
  const t = {
    name: "Rows",
    name_en: "Rows",
    structure: "records",
    schema: [],
    row_schema: [{ key: "cost", label: "金额", type: "Number", desc: "" }],
    row_key: [],
    default_method: "smart",
    regions: [],
    checks: [],
  };
  const live = {
    ...doc,
    ...makeResult({
      ...doc,
      template_snapshot: t,
      run_state: "complete",
      rows: ["a", "b"].map((row_id) => ({
        row_id,
        fields: { cost: { value: 19.59, citations: [ocr], confidence: 0.77 } },
      })),
    }),
  };
  const target = { row_id: "b", key: "cost" };
  const { next, undo } = pickTransaction(live, capture(live, 1, [0.38, 0.19, 0.95, 0.34]), {
    target,
    text: "19.50",
  });
  const c = cellAt(next, target);
  assert.equal(c.evidence_status, "matched");
  assert.equal(c.value, 19.5);
  assert.equal(c.model_confidence, null);
  assert.equal(c.original_value, 19.59);
  assert.equal(c.original_citations[0].block_id, "img");
  assert.equal(next.rows[0].fields.cost.value, 19.59);
  assert.equal(cellAt(restoreUndo(next, undo), target).value, 19.59);
  const { next: changed } = transition(next, { type: "edit", ...target, value: 9 });
  assert.equal(cellAt(changed, target).citations.length, 0);
  assert.equal(cellAt(changed, target).original_citations[0].block_id, "img");
});

test("S3 known base rectangle overlays the same pixels across capped DPR, scroll and zoom", async () => {
  const { boxStyle, pdfPixels, screenBox } = await import("../src/pageGeometry.ts");
  let css = 0,
    base = 0,
    checks = 0;
  for (const [w, h] of [
    [600, 250],
    [595.28, 841.89],
    [1440, 18000],
    [11700, 52],
  ]) {
    const box = [0.2681, 0.2694, 0.3802, 0.3903];
    for (const angle of [0, 90, 180, 270])
      for (const zoom of [0.33, 1.32, 2.55, 4])
        for (const dpr of [1, 1.5, 2, 3]) {
          const width = w * zoom,
            height = h * zoom;
          const raster = pdfPixels(width, height, dpr);
          assert.ok(
            raster.width * raster.height <= 12_000_000 && Math.max(raster.width, raster.height) <= 16_380,
          );
          const swapped = angle % 180 !== 0;
          const rect = {
            left: -77.25,
            top: -1307.75,
            width: swapped ? height : width,
            height: swapped ? width : height,
          };
          // Independent quarter-turn mapping of the actual canvas backing pixels.
          const points = [
            [box[0], box[1]],
            [box[2], box[3]],
          ].map(([u, v]) => {
            const x = ((u * width * raster.transform[0]) / raster.width) * width;
            const y = ((v * height * raster.transform[3]) / raster.height) * height;
            return [
              [x, y],
              [height - y, x],
              [width - x, height - y],
              [y, width - x],
            ][angle / 90];
          });
          const style = boxStyle(screenBox(box, angle));
          const x = (parseFloat(style.left) * rect.width) / 100,
            y = (parseFloat(style.top) * rect.height) / 100;
          const right = x + (parseFloat(style.width) * rect.width) / 100,
            bottom = y + (parseFloat(style.height) * rect.height) / 100;
          const expected = [
            Math.min(points[0][0], points[1][0]),
            Math.min(points[0][1], points[1][1]),
            Math.max(points[0][0], points[1][0]),
            Math.max(points[0][1], points[1][1]),
          ];
          css = Math.max(css, ...[x, y, right, bottom].map((v, i) => Math.abs(v - expected[i])));
          const p = fromClient(rect, angle, rect.left + x, rect.top + y);
          const q = fromClient(rect, angle, rect.left + right, rect.top + bottom);
          base = Math.max(base, ...rectangle(p, q).map((v, i) => Math.abs(v - box[i]) * (i % 2 ? h : w)));
          checks++;
        }
  }
  assert.ok(base <= 1 && css <= 2);
  console.log({ checks, maxBasePixels: base, maxProjectedCssPixels: css });
});
