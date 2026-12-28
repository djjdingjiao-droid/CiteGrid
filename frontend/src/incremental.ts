/** Addresses and template edits shared by single-cell and batch re-extraction. */
import { applySchemaFieldEdits, projectField } from "./fieldUtils.ts";
import { canExtract, hasResult, isExcluded, isProtected, isV2 } from "./resultReducer.ts";
import { templateDefinition } from "./templateV2.ts";
import type { ExtractTarget } from "./extraction";
import type { DocState, Lang, TemplatePreset } from "./types";
import type { Cells, Snapshot } from "./typesV2";

export function changedRule(d: Snapshot, target: ExtractTarget, desc: string, lang: Lang): TemplatePreset {
  const t = d.template_snapshot;
  const id = d.binding.template_id;
  if (!t || !id) throw new Error("MISSING_TEMPLATE");
  const layer = target.scope === "row" ? "row_schema" : "schema";
  const f = t[layer].find((f) => f.key === target.key);
  if (!f) throw new Error("REVISION_CONFLICT");
  const edited = applySchemaFieldEdits(f, { ...projectField(f, lang), desc }, lang);
  const next = templateDefinition({ ...t, [layer]: t[layer].map((old) => (old === f ? edited : old)) });
  return { ...next, id, template_revision: d.binding.template_revision + 1 };
}

export type SyncMode = "pending" | "refresh" | "force";

/** Resolve a column to stable addresses. Manual rows and exclusions are never implicit targets. */
export function syncTargets(
  d: Snapshot,
  keys?: readonly string[],
  mode: SyncMode = "pending",
): ExtractTarget[] {
  if (!d.template_snapshot || (!hasResult(d) && d.structure !== "single")) return [];
  const result: ExtractTarget[] = [];
  const wanted = keys && new Set(keys);
  function visit(fields: Cells, row_id: string | null) {
    for (const [key, c] of Object.entries(fields)) {
      if ((wanted && !wanted.has(key)) || (mode !== "force" && isProtected(c)) || isExcluded(d, row_id, key))
        continue;
      if (mode !== "pending" || c.state === "pending" || c.issues.includes("SCHEMA_CHANGED"))
        result.push({ scope: row_id ? "row" : "document", key, row_id });
    }
  }
  visit(d.fields, null);
  for (const row of d.rows) if (row.origin !== "manual") visit(row.fields, row.row_id);
  return result;
}

export function pendingTargets(d: Snapshot, keys?: readonly string[]): ExtractTarget[] {
  return hasResult(d) ? syncTargets(d, keys) : [];
}

export function targetIndex(targets?: readonly ExtractTarget[]) {
  const exact = new Set<string>();
  const columns = new Set<string>();
  for (const t of targets ?? []) {
    if (t.scope === "row" && !t.row_id) columns.add(t.key);
    else exact.add(JSON.stringify([t.row_id, t.key]));
  }
  return (row: string | null, key: string) =>
    !targets || (!!row && columns.has(key)) || exact.has(JSON.stringify([row, key]));
}

export function supportsDirect(d: DocState, smart: boolean) {
  return (
    !isV2(d) ||
    (smart &&
      d.structure === "single" &&
      d.template_snapshot?.default_method === "smart" &&
      !d.template_snapshot.regions.length &&
      !d.active_job_id &&
      d.sourceStatus === "ready")
  );
}

/** The old one-click command uses each document's own template. Never widen an explicit selection. */
export function directQueue(docs: DocState[], checked: ReadonlySet<string>, smart: boolean) {
  return docs
    .filter(
      (d) =>
        (!checked.size || checked.has(d.doc_id)) &&
        !d.doc_id.startsWith("local_") &&
        supportsDirect(d, smart) &&
        canExtract(d),
    )
    .map((d) => d.doc_id);
}

/** Convert a column to explicit addresses only when necessary to omit protected cells. */
export function allowedTargets(d: Snapshot, targets: ExtractTarget[], force: boolean): ExtractTarget[] {
  if (force) return targets;
  const index = targetIndex(targets);
  const result: ExtractTarget[] = [];
  let restricted = false;
  function visit(fields: Cells, row_id: string | null, manual = false) {
    for (const [key, c] of Object.entries(fields)) {
      if (!index(row_id, key)) continue;
      if (manual || isProtected(c) || isExcluded(d, row_id, key)) restricted = true;
      else result.push({ key, row_id, scope: row_id ? "row" : "document" });
    }
  }
  visit(d.fields, null);
  for (const row of d.rows) visit(row.fields, row.row_id, row.origin === "manual");
  return restricted || !result.length ? result : targets;
}
