import { isV2, uid, attachResult, encodeSnapshot } from "./resultReducer.ts";
import { hasDefinition, templateDefinition } from "./templateV2.ts";
import { syncTargets, type SyncMode } from "./incremental.ts";
import type { DocState, SchemaField, TemplatePreset } from "./types";
import type { ResultDoc } from "./typesV2";

/** A restored or undone document can be on an older revision of a known ID.
 * Only a matching definition may supply the revision of a new binding.
 */
export function workspaceTemplates(
  library: TemplatePreset[],
  docs: DocState[],
  customSchemas: Record<string, SchemaField[]>,
) {
  const templates = new Map(library.map((t) => [t.id, t]));
  const versions = new Map<string, number>();
  for (const d of docs) {
    if (!isV2(d) || !d.template_snapshot || !d.binding.template_id) continue;
    const id = d.binding.template_id;
    const rev = d.binding.template_revision;
    const previous = templates.get(id);
    if (!previous || (previous.session_only && (previous.template_revision ?? 0) < rev)) {
      templates.set(id, {
        ...d.template_snapshot,
        id,
        builtin: false,
        session_only: true,
        template_revision: rev,
      });
    }
    const key = JSON.stringify([id, d.template_snapshot]);
    versions.set(key, Math.max(versions.get(key) ?? 0, rev));
  }
  return Array.from(templates.values(), (t) => {
    if (!hasDefinition(t) || t.session_only) return t;
    const schema = t.builtin ? (customSchemas[t.id] ?? t.schema) : t.schema;
    if (!schema.length && !t.row_schema?.length) return t;
    const matching = versions.get(JSON.stringify([t.id, templateDefinition({ ...t, schema })]));
    return matching && matching > (t.template_revision ?? 1) ? { ...t, template_revision: matching } : t;
  });
}

export function syncGroup(docs: DocState[], keys: string[], mode: SyncMode) {
  const targets = docs.filter((d): d is ResultDoc => isV2(d) && syncTargets(d, keys, mode).length > 0);
  const rule = (d: ResultDoc) =>
    JSON.stringify([d.binding.template_id, d.binding.template_revision, d.template_snapshot]);
  if (new Set(targets.map(rule)).size > 1) throw new Error("MIXED_TEMPLATES");
  return targets;
}

/** A removed library entry cannot be resurrected by a result or an obsolete undo. */
export function freezeBindings(docs: DocState[], templateId: string) {
  const copies = new Map<string, string>();
  return docs.map((doc) => {
    if (!isV2(doc) || doc.binding.template_id !== templateId || !doc.template_snapshot) return doc;
    const key = JSON.stringify([doc.binding.template_revision, doc.template_snapshot]);
    const id = copies.get(key) ?? uid("session");
    copies.set(key, id);
    const result = attachResult(doc, {
      ...encodeSnapshot(doc),
      binding: { ...doc.binding, template_id: id, origin: "sample" },
      result_revision: doc.result_revision + 1,
      undo: { recognition: doc.undo.recognition },
    });
    return { ...result, undoEntry: undefined, batchUndoEntry: undefined };
  });
}
