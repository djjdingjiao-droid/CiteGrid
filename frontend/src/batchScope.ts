/** Selection is calculated once when the dialog opens. Later queue changes can only invalidate it. */
import { syncTargets, type SyncMode } from "./incremental.ts";
import type { ExtractTarget } from "./extraction";
import { confirmed, encodeSnapshot, hasResult, isProtected, isV2, uid } from "./resultReducer.ts";
import { templateDefinition } from "./templateV2.ts";
import type { DocState, TemplatePreset } from "./types";
import type { Method, ResultDoc, Snapshot, Template } from "./typesV2";

export type Reason =
  | "sample"
  | "gone"
  | "busy"
  | "failed"
  | "unready"
  | "partial"
  | "reviewed"
  | "edited"
  | "processed"
  | "other_template"
  | "other_batch"
  | "unchecked";
type Skip = { doc_id: string; reason: Reason };
export interface Choice {
  doc: DocState;
  disabled?: Reason;
  risks: Reason[];
  replace: boolean;
  edited: number;
  confirmed: number;
}
export interface Scope {
  choices: Choice[];
  selected: string[];
  recommended: string[];
  skipped: Skip[];
  needs_consent: string[];
  sample_id: string | null;
  explicit: boolean;
}
export interface Baseline {
  targets?: ExtractTarget[];
  base: Snapshot;
  replace: boolean;
  allowPartial: boolean;
  sourceStatus?: DocState["sourceStatus"];
  approved?: string;
}
export interface BatchPlan {
  session_id: string;
  batch_id: string;
  sample_id: string | null;
  sample_version?: string;
  sync_keys?: string[];
  sync_mode?: SyncMode;
  template_snapshot: Template & { id: string; template_revision: number };
  template_fingerprint: string;
  selected_ids: string[];
  per_doc_baselines: Record<string, Baseline>;
  provider_config_revision: number;
  method: Method;
  skipped: Skip[];
  created: number;
}
export function ruleKey(t: TemplatePreset) {
  return JSON.stringify([t.id, t.template_revision ?? 1, templateDefinition(t)]);
}
export function sameRule(d: Snapshot, t: TemplatePreset) {
  return (
    d.binding.template_id === t.id &&
    d.binding.template_revision === (t.template_revision ?? 1) &&
    JSON.stringify(d.template_snapshot) === JSON.stringify(templateDefinition(t))
  );
}
function version(d: Snapshot) {
  return JSON.stringify([
    d.session_id,
    d.doc_id,
    d.base_revision,
    d.result_revision,
    d.binding,
    d.template_snapshot,
  ]);
}
export function consentToken(d: Snapshot, t: TemplatePreset) {
  return JSON.stringify([version(d), ruleKey(t)]);
}

export function unavailable(d: DocState | undefined): Reason | undefined {
  if (!d) return "gone";
  if (
    d.active_job_id ||
    d.status === "extracting" ||
    d.status === "parsing" ||
    d.sourceStatus === "recognizing"
  )
    return "busy";
  if (d.status === "error" || d.sourceStatus === "failed") return "failed";
  if (!isV2(d) || !d.pages.length || d.sourceStatus === "preview_ready" || !d.base_revision) return "unready";
}
function choice(doc: DocState, sample: ResultDoc | undefined, t: TemplatePreset): Choice {
  const risks: Reason[] = [];
  const disabled =
    doc.doc_id === sample?.doc_id
      ? "sample"
      : sample && isV2(doc) && doc.session_id !== sample.session_id
        ? "gone"
        : unavailable(doc);
  let edited = 0,
    checked = 0,
    replace = false;
  if (!disabled && isV2(doc)) {
    const cells = [...Object.values(doc.fields), ...doc.rows.flatMap((r) => Object.values(r.fields))];
    edited = cells.filter(
      (c) => isProtected(c) && (c.edited || c.source_edited || c.origin === "manual"),
    ).length;
    checked = cells.filter(confirmed).length;
    const accepted = hasResult(doc);
    const other = !sameRule(doc, t);
    if (doc.sourceStatus === "partial" || doc.run_state === "partial") risks.push("partial");
    if (doc.verified || checked) risks.push("reviewed");
    if (edited) risks.push("edited");
    if (accepted) risks.push("processed");
    if (other && doc.binding.template_id && !["none", "auto"].includes(doc.binding.origin))
      risks.push("other_template");
    replace = other && !!(accepted || edited || checked || doc.verified);
  }
  return { doc, disabled, risks, replace, edited, confirmed: checked };
}

export function batchScope(
  docs: DocState[],
  checked: ReadonlySet<string>,
  sample_id: string | null,
  rule: TemplatePreset,
  explicit = checked.size > 0,
): Scope {
  const ordered = Array.from(new Map(docs.map((d) => [d.doc_id, d])).values()).sort(
    (a, b) => (a.queue_order ?? Infinity) - (b.queue_order ?? Infinity),
  );
  const sample = ordered.find((d) => d.doc_id === sample_id);
  if (sample_id && !isV2(sample)) throw new Error("REVISION_CONFLICT");
  const choices = ordered.map((d) => choice(d, isV2(sample) ? sample : undefined, rule));
  const available = choices.filter((c) => !c.disabled && !c.risks.length);
  const batch = sample && available.filter((c) => c.doc.import_batch_id === sample.import_batch_id);
  const preferred = batch?.length ? batch : available.filter((c) => c.doc.binding?.template_id === rule.id);
  const recommended = preferred.map((c) => c.doc.doc_id);
  const target = explicit ? checked : new Set(recommended);
  const skipped: Skip[] = [],
    selected: string[] = [],
    needs_consent: string[] = [];
  for (const c of choices) {
    const doc_id = c.doc.doc_id;
    if (c.disabled || !target.has(doc_id)) {
      skipped.push({ doc_id, reason: c.disabled ?? c.risks[0] ?? (explicit ? "unchecked" : "other_batch") });
    } else {
      selected.push(doc_id);
      if (c.risks.length) needs_consent.push(doc_id);
    }
  }
  if (explicit)
    for (const doc_id of checked)
      if (!ordered.some((d) => d.doc_id === doc_id)) skipped.push({ doc_id, reason: "gone" });
  return { choices, selected, skipped, needs_consent, recommended, sample_id, explicit };
}
export function overlaps(scope: Scope) {
  const ids = new Set(scope.selected);
  return scope.choices.flatMap(({ doc }) =>
    ids.has(doc.doc_id)
      ? (doc.source_doc_ids ?? []).filter((id) => ids.has(id)).map((id) => [doc.doc_id, id])
      : [],
  );
}
export function planBatch(
  scope: Scope,
  rule: TemplatePreset,
  approvals: ReadonlyMap<string, string>,
  provider_config_revision: number,
  method: Method = templateDefinition(rule).default_method,
  syncKeys?: string[],
  syncMode: SyncMode = "pending",
): BatchPlan {
  if (!scope.selected.length) throw new Error("NO_TARGETS");
  const byId = new Map(scope.choices.map((c) => [c.doc.doc_id, c]));
  const sample = scope.sample_id ? byId.get(scope.sample_id)?.doc : undefined;
  const per_doc_baselines: Record<string, Baseline> = Object.create(null);
  let session_id = sample?.session_id;
  for (const id of scope.selected) {
    const item = byId.get(id);
    if (!item || !isV2(item.doc) || id === scope.sample_id || unavailable(item.doc))
      throw new Error("REVISION_CONFLICT");
    session_id ??= item.doc.session_id;
    if (session_id !== item.doc.session_id) throw new Error("REVISION_CONFLICT");
    const targets = syncKeys ? syncTargets(item.doc, syncKeys, syncMode) : undefined;
    if (syncKeys && (!targets?.length || !sameRule(item.doc, rule) || item.replace))
      throw new Error("NO_TARGETS");
    const approved = approvals.get(id);
    if (item.risks.length && approved !== consentToken(item.doc, rule)) throw new Error("CONSENT_REQUIRED");
    per_doc_baselines[id] = {
      targets,
      base: structuredClone(encodeSnapshot(item.doc)),
      replace: item.replace,
      allowPartial: item.doc.sourceStatus === "partial",
      sourceStatus: item.doc.sourceStatus,
      approved,
    };
  }
  return {
    session_id: session_id!,
    sample_id: scope.sample_id,
    sample_version: isV2(sample) ? version(sample) : undefined,
    template_snapshot: {
      ...templateDefinition(rule),
      id: rule.id,
      template_revision: rule.template_revision ?? 1,
    },
    template_fingerprint: ruleKey(rule),
    sync_keys: syncKeys?.slice(),
    sync_mode: syncKeys ? syncMode : undefined,
    per_doc_baselines,
    selected_ids: [...scope.selected],
    skipped: structuredClone(scope.skipped),
    batch_id: uid("batch"),
    method,
    provider_config_revision,
    created: Date.now(),
  };
}

/** Re-check in memory before any new dispatch. IndexedDB performs the final check across tabs. */
export function validateTarget(p: BatchPlan, d: DocState | undefined) {
  if (!isV2(d) || unavailable(d)) throw new Error("REVISION_CONFLICT");
  const target = p.per_doc_baselines[d.doc_id];
  if (!target || target.sourceStatus !== d.sourceStatus || version(d) !== version(target.base))
    throw new Error("REVISION_CONFLICT");
}
export function validatePlan(p: BatchPlan, docs: DocState[], rule: TemplatePreset, provider: number) {
  const byId = new Map(docs.map((d) => [d.doc_id, d]));
  const sample = p.sample_id ? byId.get(p.sample_id) : undefined;
  if (
    ruleKey(rule) !== p.template_fingerprint ||
    provider !== p.provider_config_revision ||
    (p.sample_id && (!isV2(sample) || version(sample) !== p.sample_version))
  )
    throw new Error("REVISION_CONFLICT");
  for (const id of p.selected_ids) validateTarget(p, byId.get(id));
}
