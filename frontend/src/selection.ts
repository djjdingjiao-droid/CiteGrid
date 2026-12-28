import { normalizeSchemaFieldKey, parseFieldInput, valuesEqual } from "./fieldUtils.ts";
import { cellAt, commitChange, makeCell, transition, uid } from "./resultReducer.ts";
import { templateDefinition, validBox } from "./templateV2.ts";
import type { BBox, Block, Citation, SchemaField, TemplatePreset } from "./types";
import type { LabelRegion, Region, ResultDoc, Target, Template } from "./typesV2";

export type Point = [number, number];
export type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export type Handle = Edge | "move";
export function clamp(n: number, min = 0, max = 1) {
  return Math.max(min, Math.min(n, max));
}
export function rotatePoint([x, y]: Point, angle: number): Point {
  switch (((angle % 360) + 360) % 360) {
    case 0:
      return [x, y];
    case 90:
      return [1 - y, x];
    case 180:
      return [1 - x, 1 - y];
    case 270:
      return [y, 1 - x];
    default:
      throw new Error("INVALID_ROTATION");
  }
}
export function fromClient(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  angle: number,
  x: number,
  y: number,
): Point {
  if (rect.width <= 0 || rect.height <= 0) throw new Error("INVALID_SIZE");
  // Client and bounding rect are both in CSS pixels. Canvas backing resolution is irrelevant.
  return rotatePoint([clamp((x - rect.left) / rect.width), clamp((y - rect.top) / rect.height)], -angle);
}
export function rectangle([x, y]: Point, [r, b]: Point): BBox {
  return [clamp(Math.min(x, r)), clamp(Math.min(y, b)), clamp(Math.max(x, r)), clamp(Math.max(y, b))];
}
export function editRect(b: BBox, handle: Handle, [dx, dy]: Point): BBox {
  const [x, y, r, t] = b;
  if (handle === "move") {
    const u = clamp(dx, -x, 1 - r),
      v = clamp(dy, -y, 1 - t);
    return [x + u, y + v, r + u, t + v];
  }
  return rectangle(
    [x + (handle.includes("w") ? dx : 0), y + (handle.includes("n") ? dy : 0)],
    [r + (handle.includes("e") ? dx : 0), t + (handle.includes("s") ? dy : 0)],
  );
}
export function bounds(list: BBox[]): BBox {
  if (!list.length) throw new Error("EMPTY_SELECTION");
  return list.reduce<BBox>(
    ([x, y, r, t], b) => [Math.min(x, b[0]), Math.min(y, b[1]), Math.max(r, b[2]), Math.max(t, b[3])],
    [1, 1, 0, 0],
  );
}
export const mid = (b: BBox): Point => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const contains = (a: BBox, [x, y]: Point) => a[0] <= x && a[1] <= y && a[2] > x && a[3] > y;
const overlap = (a: BBox, b: BBox, i: number) =>
  Math.max(0, Math.min(a[i + 2], b[i + 2]) - Math.max(a[i], b[i])) / (b[i + 2] - b[i]);
const covers = (a: BBox, b: BBox) => overlap(a, b, 0) >= 0.965 && overlap(a, b, 1) >= 0.5;
const intersects = (a: BBox, b: BBox) => overlap(a, b, 0) > 0.04 && overlap(a, b, 1) > 0.23;

function cite(b: Block): Citation {
  return {
    block_id: b.block_id,
    source: b.source ?? "native",
    page: b.page,
    text_revision: b.text_revision ?? 1,
    text: b.text,
    bbox: b.bbox,
    quad: b.quad,
    ocr_confidence: b.ocr_confidence,
    evidence_id: b.evidence_id,
    parent_block_ids: b.parent_block_ids,
  };
}
function selectPart(b: Block, box: BBox) {
  const glyphs = Array.from(b.text);
  const chars = b.chars;
  const ref = cite(b);
  if (chars?.length === glyphs.length) {
    const idx = chars.flatMap((ch, i) => (ch && contains(box, mid(ch)) && glyphs[i].trim() ? [i] : []));
    if (!idx.length) return;
    const start = idx[0],
      end = idx[idx.length - 1] + 1;
    const part = chars.slice(start, end);
    if (part.some((ch, i) => glyphs[start + i].trim() && (!ch || !contains(box, mid(ch))))) return;
    return {
      ...ref,
      quad: undefined,
      text: glyphs.slice(start, end).join(""),
      span: [start, end] as Point,
      bbox: bounds(part.filter((ch): ch is BBox => !!ch)),
    };
  }
  const words = b.words;
  if (
    !words?.length ||
    words
      .map((w) => w.text)
      .join("")
      .replace(/\s/g, "") !== b.text.replace(/\s/g, "")
  )
    return;
  const idx = words.flatMap((w, i) => (covers(box, w.bbox) ? [i] : []));
  if (
    !idx.length ||
    idx[idx.length - 1] - idx[0] !== idx.length - 1 ||
    words.some((w, i) => !idx.includes(i) && intersects(box, w.bbox))
  )
    return;
  let cursor = 0,
    start = -1,
    end = -1;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const pos = b.text.indexOf(word.text, cursor);
    if (pos < 0 || !validBox(word.bbox) || !contains(b.bbox, mid(word.bbox))) return;
    cursor = pos + word.text.length;
    if (i === idx[0]) start = pos;
    if (i === idx[idx.length - 1]) end = cursor;
  }
  const span: Point = [Array.from(b.text.slice(0, start)).length, Array.from(b.text.slice(0, end)).length];
  return {
    ...ref,
    text: b.text.slice(start, end),
    span,
    quad: undefined,
    bbox: bounds(idx.map((i) => words[i].bbox)),
  };
}

export function pickText(blocks: Block[], page: number, box: BBox, ids?: string[]) {
  const explicit = ids && new Set(ids);
  const refs: Citation[] = [];
  let partial = false;
  for (const b of blocks) {
    if (b.page !== page) continue;
    if (explicit) {
      if (explicit.has(b.block_id)) refs.push(cite(b));
      continue;
    }
    if (b.alternative || !intersects(box, b.bbox)) continue;
    if (b.occluded?.some((area) => intersects(box, area))) {
      if (!b.occluded.some((area) => covers(area, box))) partial = true;
      continue;
    }
    if (covers(box, b.bbox) && (!b.chars || overlap(box, b.bbox, 0) > 0.997)) refs.push(cite(b));
    else {
      const sub = selectPart(b, box);
      if (sub) refs.push(sub);
      else partial = true;
    }
  }
  const lines: Citation[][] = [];
  for (const ref of refs.sort((a, b) => mid(a.bbox)[1] - mid(b.bbox)[1])) {
    const last = lines[lines.length - 1];
    const prev = last?.[0].bbox;
    if (
      !prev ||
      Math.abs(mid(ref.bbox)[1] - mid(prev)[1]) >
        0.48 * Math.max(prev[3] - prev[1], ref.bbox[3] - ref.bbox[1])
    )
      lines.push([ref]);
    else last.push(ref);
  }
  const text = lines
    .map((row) =>
      row
        .sort((a, b) => a.bbox[0] - b.bbox[0])
        .map((r) => r.text)
        .join("\t"),
    )
    .join("\n");
  return { text, refs: lines.flat(), partial, lines };
}

export function canPickPage(d: ResultDoc, page: number) {
  const p = d.pages.find((p) => p.page === page);
  return (
    !!p &&
    (!d.active_job_id || p.status === "ready" || p.status === "partial") &&
    d.status !== "extracting" &&
    d.status !== "parsing"
  );
}

/** Initial imports publish pages independently. Never rebase across user edits or a reread. */
export function advancePick(pick: SelectionDraft, before: ResultDoc, next: ResultDoc) {
  if (
    !before.active_job_id ||
    before.doc_id !== pick.doc_id ||
    next.doc_id !== pick.doc_id ||
    next.session_id !== pick.session_id ||
    next.base_revision <= before.base_revision ||
    before.base_revision !== pick.base_revision ||
    before.result_revision !== pick.result_revision ||
    next.result_revision !== pick.result_revision + 1 ||
    next.text_revision_by_page[pick.page] !== pick.text_revision ||
    !pick.text_revision ||
    Object.entries(before.text_revision_by_page).some(([p, v]) => v && v !== next.text_revision_by_page[+p])
  )
    return pick;
  return capture(next, pick.page, pick.box, pick.ids);
}
export function capture(d: ResultDoc, page: number, box: BBox, ids?: string[]) {
  return {
    doc_id: d.doc_id,
    session_id: d.session_id,
    result_revision: d.result_revision,
    base_revision: d.base_revision,
    text_revision: d.text_revision_by_page[page],
    page,
    box,
    ids,
  };
}
export type SelectionDraft = ReturnType<typeof capture>;
export type PickOptions = (
  | { target: Target; field?: never }
  | { field: Omit<SchemaField, "key">; row_id: string | null; target?: never }
) & { text: string; addMain?: boolean; saveRule?: boolean; saveAs?: string; anchor?: LabelRegion["anchor"] };
export function checkPick(d: ResultDoc, p: SelectionDraft) {
  if (
    d.doc_id !== p.doc_id ||
    d.session_id !== p.session_id ||
    d.result_revision !== p.result_revision ||
    d.base_revision !== p.base_revision ||
    d.text_revision_by_page[p.page] !== p.text_revision ||
    !d.pages.some((pg) => pg.page === p.page) ||
    !validBox(p.box)
  )
    throw new Error("REVISION_CONFLICT");
}

export function sampleTemplate(t: Template, name?: string): TemplatePreset {
  return {
    ...templateDefinition({ ...t, ...(name ? { name, name_en: name } : {}) }),
    template_revision: 1,
    id: uid(name ? "custom" : "sample"),
    created_at: new Date().toISOString(),
    builtin: false,
  };
}

export function pickTransaction(d: ResultDoc, p: SelectionDraft, options: PickOptions) {
  checkPick(d, p);
  const page = d.pages.find((pg) => pg.page === p.page)!;
  const selected = pickText(d.blocks, p.page, p.box, p.ids);
  const old: Template = d.template_snapshot ?? {
    name: "本次选区",
    name_en: "Selected fields",
    structure: "single",
    schema: [],
    row_schema: [],
    row_key: [],
    checks: [],
    default_method: "fixed",
    regions: [],
  };
  let t = old,
    draft = d;
  let target = options.target;
  let saved: TemplatePreset | undefined;
  if (options.field) {
    const row = options.row_id !== null;
    if (
      (row && !d.rows.some((r) => r.row_id === options.row_id)) ||
      (!row && t.structure === "records" && !options.addMain)
    )
      throw new Error("TARGET_MISSING");
    const keys = new Set([...t.schema, ...t.row_schema].map((f) => f.key));
    const key = normalizeSchemaFieldKey(options.field.label, keys, keys.size + 1);
    const field = { ...options.field, key, label: options.field.label.trim() };
    target = { key, row_id: options.row_id };
    if (row) {
      t = { ...t, row_schema: [...t.row_schema, field] };
      draft = {
        ...d,
        rows: d.rows.map((r) => ({ ...r, fields: { ...r.fields, [key]: makeCell(t, field, true) } })),
      };
    } else {
      t = { ...t, structure: t.row_schema.length ? "master_detail" : "single", schema: [...t.schema, field] };
      draft = { ...d, fields: { ...d.fields, [key]: makeCell(t, field, false) } };
    }
  }
  if (!target || !cellAt(draft, target)) throw new Error("TARGET_MISSING");
  const { key, row_id } = target;
  if (options.saveRule && row_id === null) {
    const base = {
      id: uid("region"),
      key,
      scope: "document" as const,
      bbox: p.box,
      ...(p.page === 1 ? { page_rule: "first" as const } : { page_rule: "number" as const, page: p.page }),
    };
    const rule: Region = options.anchor
      ? { ...base, kind: "label", anchor: options.anchor }
      : { ...base, kind: "rect", page_aspect: page.width / page.height };
    t = {
      ...t,
      regions: [...t.regions.filter((r) => r.kind === "table" || r.key !== key), rule],
      default_method: t.row_schema.length || t.schema.length > 1 ? t.default_method : "fixed",
    };
  }
  if (t !== old || options.saveAs) {
    const name = options.saveAs?.trim();
    if (!d.template_snapshot && t.schema.length) {
      const first = t.schema[0].label.slice(0, 34);
      t = { ...t, name: "字段 · " + first, name_en: "Fields · " + first };
    }
    const preset = sampleTemplate(t);
    t = templateDefinition(preset);
    draft = {
      ...draft,
      template_snapshot: t,
      binding: { template_id: preset.id, template_revision: 1, origin: "sample" },
    };
    if (name) saved = sampleTemplate(t, name);
  }
  const def = (row_id === null ? t.schema : t.row_schema).find((f) => f.key === key)!;
  const value = parseFieldInput(options.text, def.type);
  if (value == null) throw new Error("EMPTY_SELECTION");
  const unchanged = selected.text.trim() && valuesEqual(parseFieldInput(selected.text, def.type), value);
  const citations: Citation[] = unchanged
    ? selected.refs
    : [
        {
          page: p.page,
          bbox: p.box,
          source: "manual_region",
          text_revision: p.text_revision,
          block_id: null,
        },
      ];
  const edited = transition(draft, { type: "edit", ...target, value, citations }).next;
  return { ...commitChange(d, edited), target, saved };
}
