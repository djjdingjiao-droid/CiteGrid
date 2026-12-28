import type { SchemaField, TemplatePreset } from "./types";
import type { Region, Template } from "./typesV2";

export const TEMPLATES_V2 = "citegrid_templates_v2";

export function hasDefinition(t?: Pick<TemplatePreset, "schema" | "row_schema" | "structure"> | null) {
  return (
    !!t &&
    t.schema.length > 0 === (t.structure !== "records") &&
    Boolean(t.row_schema?.length) === ((t.structure ?? "single") !== "single")
  );
}

export function isExtended(t: Partial<TemplatePreset>) {
  return !!(
    (t.structure && t.structure !== "single") ||
    t.regions?.length ||
    t.row_schema?.length ||
    t.checks?.length ||
    t.schema?.some((f) => f.required) ||
    t.default_method === "fixed"
  );
}

export function validBox(a: unknown) {
  return (
    Array.isArray(a) &&
    a.length === 4 &&
    a.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
    a[0] < a[2] &&
    a[1] < a[3]
  );
}

function check(ok: unknown, path: string): asserts ok {
  if (!ok) throw new Error("INVALID_TEMPLATE: " + path);
}

const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const unique = (list: string[]) => new Set(list).size === list.length;
function onlyKeys(obj: object, keys: string[], path: string) {
  check(obj && Object.keys(obj).every((k) => keys.includes(k)), path);
}

function definition(f: SchemaField, i: number): SchemaField {
  const path = "schema[" + i + "]";
  check(f && text(f.key) && text(f.label) && ["String", "List", "Number", "Date"].includes(f.type), path);
  check(
    [f.desc, f.desc_en, f.label_en].every((v) => v == null || typeof v === "string"),
    path,
  );
  check(f.required == null || typeof f.required === "boolean", path + ".required");
  return {
    key: f.key,
    label: f.label,
    type: f.type,
    desc: f.desc ?? "",
    ...(f.label_en ? { label_en: f.label_en } : {}),
    ...(f.desc_en ? { desc_en: f.desc_en } : {}),
    ...(f.required ? { required: true } : {}),
  };
}

function validateRegions(t: Template) {
  const common = ["id", "page", "page_rule", "bbox", "kind", "scope"];
  const bound = new Set<string>();
  check(Array.isArray(t.regions) && unique(t.regions.map((r) => r.id)), "regions");
  check(t.regions.filter((r) => r.kind === "table").length <= 1, "regions.table");
  t.regions.forEach((r: Region, i) => {
    const path = "regions[" + i + "]";
    check(text(r.id) && validBox(r.bbox) && ["first", "last", "number", "each"].includes(r.page_rule), path);
    check(
      r.page_rule === "number" ? Number.isInteger(r.page) && r.page! > 0 : r.page == null,
      path + ".page",
    );
    if (r.kind === "table") {
      onlyKeys(
        r,
        [
          ...common,
          "columns",
          "header",
          "row_start_key",
          "line_height",
          "stop_labels",
          "continuation",
          "page_aspect",
          "stop_key",
          "end_y",
          "wrap_keys",
        ],
        path,
      );
      check(r.scope === "table" && Array.isArray(r.columns) && r.columns.length > 0, path + ".columns");
      const keys = r.columns.map((c) => c.key);
      check(
        unique(keys) && keys.includes(r.row_start_key) && (!r.stop_key || keys.includes(r.stop_key)),
        path + ".row_start_key",
      );
      check(
        r.header === null
          ? (r.page_aspect ?? 0) > 0
          : Array.isArray(r.header) && r.header.length === keys.length && r.header.every(text),
        path + ".header",
      );
      check(
        r.page_aspect == null || (Number.isFinite(r.page_aspect) && r.page_aspect > 0),
        path + ".page_aspect",
      );
      check(Array.isArray(r.stop_labels) && r.stop_labels.every(text), path + ".stop_labels");
      check(r.continuation === "continuous" || r.continuation === "repeat_header", path + ".continuation");
      check(Number.isFinite(r.line_height) && r.line_height > 0, path + ".line_height");
      check(
        r.end_y == null || (Number.isFinite(r.end_y) && r.end_y > r.bbox[1] && r.end_y <= 1),
        path + ".end_y",
      );
      check(
        !r.wrap_keys ||
          r.wrap_keys.every(
            (k) => keys.includes(k) && t.row_schema.some((f) => f.key === k && f.type === "String"),
          ),
        path + ".wrap_keys",
      );
      let right = 0;
      for (const c of r.columns) {
        onlyKeys(c, ["key", "x", "header_center"], path + ".columns");
        check(
          t.row_schema.some((f) => f.key === c.key) &&
            Array.isArray(c.x) &&
            c.x.length === 2 &&
            c.x.every(Number.isFinite) &&
            c.x[0] >= right &&
            c.x[1] > c.x[0] &&
            c.x[1] <= 1,
          path + ".columns.x",
        );
        check(
          c.header_center == null ||
            (Number.isFinite(c.header_center) && c.header_center >= c.x[0] && c.header_center <= c.x[1]),
          path + ".header_center",
        );
        right = c.x[1];
      }
    } else {
      check(
        r.scope === "document" && t.schema.some((f) => f.key === r.key) && !bound.has(r.key),
        path + ".key",
      );
      bound.add(r.key);
      if (r.kind === "rect") {
        onlyKeys(r, [...common, "key", "page_aspect"], path);
        check(Number.isFinite(r.page_aspect) && r.page_aspect > 0, path + ".page_aspect");
      } else {
        onlyKeys(r, [...common, "key", "anchor", "search_bbox"], path);
        check(
          r.kind === "label" &&
            r.anchor &&
            text(r.anchor.text) &&
            validBox(r.anchor.bbox) &&
            ["right", "below"].includes(r.anchor.side) &&
            (!r.search_bbox || validBox(r.search_bbox)),
          path + ".anchor",
        );
        onlyKeys(r.anchor, ["text", "bbox", "side"], path + ".anchor");
      }
    }
  });
}

/** Strictly project the exchange schema. The current sample and credentials are never copied. */
export function templateDefinition(
  src: Pick<TemplatePreset, "name" | "schema"> & Partial<TemplatePreset>,
): Template {
  check(text(src.name) && (src.name_en == null || typeof src.name_en === "string"), "name");
  check(
    Array.isArray(src.schema) && (src.row_schema === undefined || Array.isArray(src.row_schema)),
    "schema",
  );
  const result: Template = {
    name: src.name,
    name_en: src.name_en || src.name,
    schema: src.schema.map(definition),
    structure: src.structure ?? "single",
    row_schema: (src.row_schema ?? []).map(definition),
    row_key: structuredClone(src.row_key ?? []),
    default_method: src.default_method ?? "smart",
    regions: structuredClone(src.regions ?? []),
    checks: structuredClone(src.checks ?? []),
  };
  check(
    ["single", "records", "master_detail"].includes(result.structure) && hasDefinition(result),
    "structure",
  );
  check(["smart", "fixed"].includes(result.default_method), "default_method");
  check(unique([...result.schema, ...result.row_schema].map((f) => f.key)), "schema.key");
  check(
    Array.isArray(result.row_key) &&
      unique(result.row_key) &&
      result.row_key.every((k) => result.row_schema.some((f) => f.key === k)),
    "row_key",
  );
  validateRegions(result);
  check(
    Array.isArray(result.checks) &&
      unique(result.checks.map((c) => JSON.stringify([c.row_field, c.document_field]))),
    "checks",
  );
  for (const c of result.checks) {
    onlyKeys(c, ["kind", "row_field", "document_field", "tolerance"], "checks");
    check(
      c.kind === "sum" &&
        result.schema.some((f) => f.key === c.document_field && f.type === "Number") &&
        result.row_schema.some((f) => f.key === c.row_field && f.type === "Number") &&
        typeof c.tolerance === "string" &&
        c.tolerance.length <= 40 &&
        /^\d+(\.\d+)?$/.test(c.tolerance),
      "checks.sum",
    );
  }
  return result;
}

export function loadTemplateLibrary(legacy: TemplatePreset[]): TemplatePreset[] {
  const raw = localStorage.getItem(TEMPLATES_V2);
  if (raw === null) return legacy;
  const { version, templates, deleted } = JSON.parse(raw);
  check(version === 2 && Array.isArray(templates) && Array.isArray(deleted), "library");
  const stored = (templates as TemplatePreset[]).map((t) => {
    check(text(t.id), "id");
    return {
      ...templateDefinition(t),
      id: t.id,
      builtin: false,
      created_at: t.created_at,
      template_revision: t.template_revision,
    };
  });
  const known = new Set([...stored.map((t) => t.id), ...deleted]);
  return [...stored, ...legacy.filter((t) => !known.has(t.id))];
}

export function saveTemplateLibrary(templates: TemplatePreset[], legacy: TemplatePreset[]) {
  const custom = templates.filter((t) => !t.builtin && !t.session_only && !t.id.startsWith("session_"));
  const payload = JSON.stringify({
    version: 2,
    templates: custom.map((t) => ({
      ...templateDefinition(t),
      id: t.id,
      created_at: t.created_at,
      template_revision: t.template_revision ?? 1,
    })),
    deleted: legacy.filter((t) => !custom.some((c) => c.id === t.id)).map((t) => t.id),
  });
  localStorage.setItem(TEMPLATES_V2, payload);
  if (localStorage.getItem(TEMPLATES_V2) !== payload) throw new Error("SAVE_FAILED");
}
