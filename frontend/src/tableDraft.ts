import { clamp } from "./selection.ts";
import { templateDefinition } from "./templateV2.ts";
import type { BBox, FieldType, Lang } from "./types";
import type { Structure, TableRegion, Template } from "./typesV2";

export type BandHint = { text: string; bbox: BBox };
interface ColumnHint {
  left: number;
  right: number;
  center: number;
  title: string;
  type: FieldType;
}
export interface LayoutHint {
  structure: Structure;
  reason: string;
  columns: ColumnHint[];
  header_index: number;
  needs_confirmation: boolean;
  estimated_rows: number;
  line_height: number;
  bands: BandHint[];
}
export type GridColumn = ColumnHint & {
  key: string;
  label: string;
  required: boolean;
  include: boolean;
  wrap: boolean;
  desc: string;
};
export interface Grid {
  box: BBox;
  page: number;
  width: number;
  height: number;
  columns: GridColumn[];
  headerIndex: number;
  startIndex: number;
  endIndex: number | null;
  rowStart: string;
  stopLabels: string;
  stopKey: string;
  rowKey: string;
  continuous: boolean;
  pageRule: TableRegion["page_rule"];
  lineHeight: number;
  bands: BandHint[];
  needsConfirmation: boolean;
  name: string;
  lang: Lang;
  reason: string;
  estimated: number;
}

export function gridFromHint(
  hint: LayoutHint,
  box: BBox,
  page: number,
  width: number,
  height: number,
  lang: Lang,
): Grid {
  const columns = hint.columns.map((c, i) => ({
    ...c,
    key: "column_" + (i + 1),
    label: c.title || (lang === "zh" ? "列 " : "Column ") + (i + 1),
    required: false,
    include: true,
    wrap: false,
    desc: "",
  }));
  return {
    columns,
    box,
    page,
    width,
    height,
    lang,
    headerIndex: hint.header_index,
    startIndex: hint.header_index + 1,
    endIndex: null,
    lineHeight: hint.line_height,
    bands: hint.bands,
    rowStart: columns[0].key,
    rowKey: "",
    stopKey: columns[0].key,
    continuous: false,
    pageRule: "each",
    stopLabels: lang === "zh" ? "合计, 总计" : "Total, Grand total",
    needsConfirmation: hint.needs_confirmation,
    name: "",
    reason: hint.reason,
    estimated: hint.estimated_rows,
  };
}

export function moveLine(g: Grid, i: number, x: number): Grid {
  const before = g.columns[i],
    after = g.columns[i + 1];
  const min = 2 / g.width;
  if (!before || !after || !Number.isFinite(x)) return g;
  const value = clamp(x, before.left + min, after.right - min);
  return {
    ...g,
    columns: g.columns.map((c, j) =>
      j === i
        ? { ...c, right: value, center: clamp(c.center, c.left, value) }
        : j === i + 1
          ? { ...c, left: value, center: clamp(c.center, value, c.right) }
          : c,
    ),
  };
}

export function insertColumn(g: Grid, index: number): Grid {
  const columns = g.columns.slice(),
    base = columns[index];
  if (!base || (base.right - base.left) * g.width < 5) return g;
  const split = (base.left + base.right) / 2;
  let id = columns.length + 1;
  while (columns.some((c) => c.key === "column_" + id)) id++;
  columns.splice(
    index,
    1,
    { ...base, right: split, center: (base.left + split) / 2 },
    {
      ...base,
      key: "column_" + id,
      label: (g.lang === "zh" ? "新列 " : "Column ") + id,
      title: "",
      type: "String",
      desc: "",
      required: false,
      include: true,
      wrap: false,
      left: split,
      center: (base.right + split) / 2,
    },
  );
  return { ...g, columns };
}
export function removeLine(g: Grid, index: number): Grid {
  const columns = g.columns.slice(),
    a = columns[index],
    b = columns[index + 1];
  if (!a || !b) return g;
  columns.splice(index, 2, {
    ...a,
    right: b.right,
    center: (a.left + b.right) / 2,
    title: a.title + b.title,
  });
  return {
    ...g,
    columns,
    rowStart: g.rowStart === b.key ? a.key : g.rowStart,
    stopKey: g.stopKey === b.key ? a.key : g.stopKey,
    rowKey: g.rowKey === b.key ? "" : g.rowKey,
  };
}

export function templateFromGrid(g: Grid, main?: Template | null): Template {
  const [l, t, r, b] = g.box;
  const cols = g.columns.filter((c) => c.include);
  if (!cols.length || cols.some((c) => !c.label.trim() || (g.headerIndex >= 0 && !c.title.trim())))
    throw new Error("MISSING_HEADERS");
  const defs = main?.schema ?? [];
  const keys = new Set(defs.map((d) => d.key));
  const map = new Map<string, string>();
  const rows = cols.map((c) => {
    let key = c.key;
    while (keys.has(key)) key = "row_" + key;
    keys.add(key);
    map.set(c.key, key);
    return { key, type: c.type, label: c.label.trim(), desc: c.desc.trim(), required: c.required };
  });
  const start =
    g.startIndex > 0 && g.startIndex < g.bands.length
      ? (g.bands[g.startIndex - 1].bbox[3] + g.bands[g.startIndex].bbox[1]) / 2
      : t;
  const y = g.headerIndex === -1 ? start : t;
  if (g.endIndex != null && g.endIndex < g.startIndex) throw new Error("INVALID_RANGE");
  const end =
    g.endIndex === null
      ? undefined
      : g.endIndex >= g.bands.length - 1
        ? b
        : (g.bands[g.endIndex].bbox[3] + g.bands[g.endIndex + 1].bbox[1]) / 2;
  const local = (v: number) => clamp((v - l) / (r - l));
  const table: TableRegion = {
    id: "table",
    kind: "table",
    scope: "table",
    bbox: [l, y, r, b],
    page_rule: g.pageRule,
    ...(g.pageRule === "number" ? { page: g.page } : {}),
    columns: cols.map((c) => ({
      key: map.get(c.key)!,
      x: [local(c.left), local(c.right)],
      ...(g.headerIndex >= 0 ? { header_center: local(c.center) } : {}),
    })),
    header: g.headerIndex < 0 ? null : cols.map((c) => c.title.trim()),
    row_start_key: map.get(g.rowStart) ?? rows[0].key,
    line_height: g.lineHeight,
    stop_labels: g.stopLabels
      .split(/[,，;；\n]/)
      .map((v) => v.trim())
      .filter(Boolean),
    stop_key: map.get(g.stopKey) ?? rows[0].key,
    wrap_keys: cols.filter((c) => c.wrap && c.type === "String").map((c) => map.get(c.key)!),
    continuation: g.continuous ? "continuous" : "repeat_header",
    page_aspect: g.width / g.height,
    ...(end == null ? {} : { end_y: end }),
  };
  const first = cols[0].label.trim().slice(0, 30);
  return templateDefinition({
    name: g.name.trim() || "明细 · " + first,
    name_en: g.name.trim() || "Rows · " + first,
    structure: defs.length ? "master_detail" : "records",
    schema: defs,
    row_schema: rows,
    row_key: map.has(g.rowKey) ? [map.get(g.rowKey)!] : [],
    default_method: "fixed",
    regions: [...(main?.regions.filter((r) => r.kind !== "table") ?? []), table],
    checks: [],
  });
}
