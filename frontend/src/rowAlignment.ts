/** Stable row identity for previews, retries and incremental updates. */
import type { ExtractTarget } from "./extraction";
import { targetIndex } from "./incremental.ts";
import {
  blockers,
  cellsFor,
  commitChange,
  encodeSnapshot,
  hasResult,
  isExcluded,
  isProtected,
  makeCell,
  reviewCount,
  uid,
} from "./resultReducer.ts";
import { templateDefinition } from "./templateV2.ts";
import type { Citation, FieldResult, SchemaField, TemplatePreset, Warning } from "./types";
import type { Binding, Cell, Cells, Coverage, Issue, Method, Row, Snapshot, Template } from "./typesV2";

export type CandidateFields = Record<string, Partial<FieldResult>>;
export type CandidateRow = {
  candidate_id: string;
  target_row_id?: string;
  fields: CandidateFields;
  source_refs: Citation[];
  page?: number;
  bbox?: Citation["bbox"];
  region_id?: string;
};
export interface Candidate {
  doc_id: string;
  base_revision: number;
  template_revision: number;
  method: Method;
  partial: boolean;
  fields: CandidateFields;
  rows: CandidateRow[];
  coverage: Coverage;
  issues: Issue[];
  warnings: Warning[];
  local_rereads?: number;
}
export interface AcceptOptions {
  preset?: TemplatePreset;
  origin?: Binding["origin"];
  replace?: boolean;
  incremental?: boolean;
  keys?: string[];
  targets?: ExtractTarget[];
  force?: boolean;
  allowZero?: boolean;
  allowPartial?: boolean;
  batchId?: string;
  assignments?: Record<string, string>; // Explicit candidate id -> stable row ID, "new" or "skip".
  keepUnmatched?: boolean;
  carryMain?: boolean; // Only for adding the first detail table to an existing single record.
}
type Alignment = { matches: Map<string, string>; conflicts: string[]; added: string[]; absent: string[] };

function businessKey(fields: CandidateFields, keys: string[]) {
  if (!keys.length) return "";
  const values = keys.map((key) => fields[key]?.value);
  if (values.some((v) => v == null || !String(v).trim())) return "";
  return JSON.stringify(values.map((v) => String(v).normalize("NFKC").trim()));
}
function grouped<T>(rows: T[], key: (row: T) => string) {
  const result = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    const group = result.get(k);
    if (group) group.push(r);
    else result.set(k, [r]);
  }
  return result;
}

function sources(r: CandidateRow | Row, t: Template) {
  const keys = t.row_key.length
    ? t.row_key
    : t.row_schema.filter((f) => f.type !== "Number").map((f) => f.key);
  const preferred = keys.flatMap((k) => r.fields[k]?.citations ?? []);
  return (preferred.length ? preferred : r.source_refs).filter(
    (r) => r.block_id || r.parent_block_ids?.length,
  );
}
function identities(refs: Citation[]) {
  return refs.flatMap((r) =>
    (r.block_id ? [r.block_id] : (r.parent_block_ids ?? [])).map((id) =>
      JSON.stringify([r.page, r.text_revision, id, r.span ?? null]),
    ),
  );
}
function originConflict(a: Citation[], b: Citation[]) {
  if (!a.length || !b.length) return false;
  const ids = new Set(identities(a));
  if (identities(b).some((id) => ids.has(id))) return false;
  return !a.some((one) =>
    b.some(
      (two) =>
        one.page === two.page &&
        Math.min(one.bbox[3], two.bbox[3]) > Math.max(one.bbox[1], two.bbox[1]) &&
        Math.min(one.bbox[2], two.bbox[2]) > Math.max(one.bbox[0], two.bbox[0]),
    ),
  );
}
export function alignRows(
  doc: Snapshot,
  rows: CandidateRow[],
  assignments: Record<string, string> = {},
): Alignment {
  const matches = new Map<string, string>(),
    conflicts = new Set<string>(),
    added: string[] = [];
  const found = new Map<string, string>();
  const template = doc.template_snapshot!;
  const byID = new Map(doc.rows.map((r) => [r.row_id, r]));
  const primary = (r: CandidateRow | Row) => businessKey(r.fields, template.row_key);
  const old = grouped(doc.rows, primary),
    incoming = grouped(rows, primary);
  const lookup = new Map<string, Set<string>>();
  for (const row of doc.rows)
    for (const id of identities(sources(row, template))) {
      const group = lookup.get(id) ?? new Set<string>();
      group.add(row.row_id);
      lookup.set(id, group);
    }
  for (const r of rows) {
    const id = r.candidate_id;
    const explicit = assignments[id];
    if (explicit === "skip") continue;
    if (explicit === "new") {
      added.push(id);
      continue;
    }
    const key = primary(r),
      prior = old.get(key) ?? [];
    const refs = sources(r, template);
    let match: Row | undefined;
    if (explicit || r.target_row_id) {
      match = byID.get(explicit || r.target_row_id!);
      if (!match || (!explicit && originConflict(sources(match, template), refs))) {
        conflicts.add(id);
        continue;
      }
    } else if (key && (prior.length > 1 || (incoming.get(key)?.length ?? 0) > 1)) {
      conflicts.add(id);
      continue;
    } else if (prior.length === 1) {
      if (originConflict(sources(prior[0], template), refs)) {
        conflicts.add(id);
        continue;
      }
      match = prior[0];
    } else {
      const hits = new Set(identities(refs).flatMap((id) => [...(lookup.get(id) ?? [])]));
      if (hits.size > 1) {
        conflicts.add(id);
        continue;
      }
      if (hits.size === 1) {
        match = byID.get([...hits][0]);
        if (key && match && primary(match) && primary(match) !== key) {
          conflicts.add(id);
          continue;
        }
      }
    }
    if (!match) {
      added.push(id);
      continue;
    }
    const collision = found.get(match.row_id);
    if (collision) {
      conflicts.add(id);
      conflicts.add(collision);
      matches.delete(collision);
      continue;
    }
    found.set(match.row_id, id);
    matches.set(id, match.row_id);
  }
  const linked = new Set(matches.values());
  return {
    matches,
    conflicts: [...conflicts],
    added,
    absent: doc.rows.filter((r) => !linked.has(r.row_id)).map((r) => r.row_id),
  };
}

const unresolved = (field: Partial<FieldResult>) =>
  ["blocked", "unreadable", "failed"].includes(field.state ?? "");
function safeFields(input: CandidateFields): CandidateFields {
  return Object.fromEntries(
    Object.entries(input).map(([k, v]) => [
      k,
      unresolved(v)
        ? {
            ...v,
            value: null,
            citations: [],
            original_value: null,
            original_citations: [],
            evidence_status: "unverified",
            needs_review: true,
          }
        : v,
    ]),
  );
}
export function mergeCandidate(live: Snapshot, base: Snapshot, p: Candidate, opts: AcceptOptions = {}) {
  const preset = opts.preset;
  if (
    p.doc_id !== live.doc_id ||
    base.doc_id !== live.doc_id ||
    base.session_id !== live.session_id ||
    p.base_revision !== live.base_revision ||
    base.base_revision !== live.base_revision ||
    base.binding.template_id !== live.binding.template_id ||
    base.binding.template_revision !== live.binding.template_revision ||
    p.template_revision !== (preset?.template_revision ?? (preset ? 1 : live.binding.template_revision))
  )
    throw new Error("REVISION_CONFLICT");
  if (p.issues.some((i) => i.code === "LAYOUT_MISMATCH" && !i.resolution)) throw new Error("LAYOUT_MISMATCH");
  if (
    (p.partial ||
      p.coverage.truncated ||
      p.coverage.missing_ranges.length ||
      p.issues.some((i) => i.severity === "block" && !i.resolution)) &&
    !opts.allowPartial
  )
    throw new Error("PARTIAL");
  const t = preset ? templateDefinition(preset) : live.template_snapshot;
  if (!t) throw new Error("MISSING_TEMPLATE");
  const rebinding =
    !!preset &&
    (preset.id !== live.binding.template_id || JSON.stringify(t) !== JSON.stringify(live.template_snapshot));
  if (
    opts.carryMain &&
    (!rebinding ||
      live.structure !== "single" ||
      t.structure !== "master_detail" ||
      opts.origin !== "sample" ||
      JSON.stringify(live.template_snapshot?.schema) !== JSON.stringify(t.schema) ||
      live.rows.length ||
      Object.keys(p.fields).length ||
      blockers(live).length)
  )
    throw new Error("INCOMPATIBLE_STRUCTURE");
  if (
    rebinding &&
    (live.result_revision !== base.result_revision || (hasResult(live) && !opts.replace && !opts.carryMain))
  )
    throw new Error("REPLACEMENT_REQUIRES_PREVIEW");
  const replace = rebinding || !!opts.replace;
  if (replace && live.result_revision !== base.result_revision) throw new Error("REVISION_CONFLICT");
  if (new Set(p.rows.map((r) => r.candidate_id)).size !== p.rows.length) throw new Error("ROW_CONFLICT");
  if (
    t.row_schema.length &&
    !p.rows.length &&
    !opts.incremental &&
    (!opts.allowZero || p.coverage.expected_rows !== 0 || p.coverage.count_status !== "exact" || p.partial)
  )
    throw new Error("EMPTY_REQUIRES_CONFIRMATION");
  if (
    !opts.incremental &&
    t.row_schema.length &&
    p.coverage.count_status === "exact" &&
    (p.coverage.observed_rows !== p.rows.length || p.coverage.expected_rows !== p.rows.length)
  )
    throw new Error("PARTIAL");
  if (rebinding && hasResult(live) && p.partial && !opts.carryMain) throw new Error("PARTIAL_REPLACEMENT");
  const template: Template = t;
  const binding: Binding = preset
    ? {
        template_id: preset.id,
        template_revision: preset.template_revision ?? 1,
        origin: opts.origin ?? "applied",
      }
    : live.binding;
  const clear = replace || (!opts.incremental && !p.rows.length && !!opts.allowZero);
  const align =
    !clear && base.rows.length
      ? alignRows(base, p.rows, opts.assignments)
      : {
          matches: new Map<string, string>(),
          conflicts: [],
          absent: [],
          added: p.rows.map((r) => r.candidate_id),
        };
  if (
    align.conflicts.length ||
    (opts.incremental && align.added.length) ||
    (align.absent.length && !opts.incremental && !opts.keepUnmatched && !p.partial)
  )
    throw new Error("ROW_CONFLICT");
  const byId = new Map(live.rows.map((r) => [r.row_id, r]));
  if ([...align.matches.values()].some((id) => !byId.has(id) || live.deleted_rows[id]))
    throw new Error("ROW_CONFLICT");
  const prior = new Map(base.rows.map((r) => [r.row_id, r]));
  const mapped = new Map(align.matches);
  const targets = new Set<string>();
  const accepts = targetIndex(opts.targets);
  let protectedCount = 0,
    written = 0;
  function update(
    defs: SchemaField[],
    incoming: CandidateFields,
    row_id: string | null,
    old?: Cells,
    previous?: Cells,
  ) {
    const fields: Cells = old ? { ...old } : cellsFor(template, row_id !== null);
    const raw = safeFields(incoming);
    for (const f of defs) {
      if ((opts.keys && !opts.keys.includes(f.key)) || !accepts(row_id, f.key)) continue;
      const proposal = raw[f.key];
      if (!proposal) {
        if (!opts.incremental) throw new Error("PARTIAL");
        continue;
      }
      const last = old?.[f.key];
      if (
        last &&
        (previous?.[f.key]?.cell_revision !== last.cell_revision ||
          previous?.[f.key]?.evidence_revision !== last.evidence_revision ||
          isExcluded(live, row_id, f.key) ||
          (!opts.force && (isProtected(last) || (row_id && byId.get(row_id)?.origin === "manual"))))
      ) {
        protectedCount++;
        continue;
      }
      targets.add(JSON.stringify([row_id, f.key]));
      if (last && last.state !== "pending" && unresolved(proposal)) continue;
      if (
        !unresolved(proposal) &&
        proposal.value != null &&
        (f.type === "Number"
          ? typeof proposal.value !== "number" || !Number.isFinite(proposal.value)
          : f.type === "List"
            ? !Array.isArray(proposal.value)
            : typeof proposal.value !== "string")
      )
        throw new Error("INVALID_CANDIDATE");
      const c: Cell = makeCell(template, f, row_id !== null, {
        ...proposal,
        original_value: proposal.value ?? null,
        original_citations: proposal.citations ?? [],
        original_model_confidence: proposal.model_confidence,
        origin: p.method,
        confirmed_revision: null,
        cell_revision: (last?.cell_revision ?? 0) + 1,
        evidence_revision: (last?.evidence_revision ?? 0) + 1,
        schema_fingerprint: undefined,
        edited: false,
        source_edited: false,
      });
      fields[f.key] = c;
      if (!unresolved(proposal)) written++;
    }
    return fields;
  }
  const fields = opts.carryMain
    ? live.fields
    : update(t.schema, p.fields, null, replace ? undefined : live.fields, replace ? undefined : base.fields);
  const rows = clear ? [] : live.rows.slice();
  const index = new Map(rows.map((r, i) => [r.row_id, i]));
  for (const item of p.rows) {
    const id = item.candidate_id;
    if (opts.assignments?.[id] === "skip") continue;
    const row_id = mapped.get(id) ?? uid("row");
    mapped.set(id, row_id);
    const last = clear ? undefined : byId.get(row_id);
    const fields = update(t.row_schema, item.fields, row_id, last?.fields, prior.get(row_id)?.fields);
    if (
      opts.incremental &&
      last &&
      !Object.keys(item.fields).some((k) => targets.has(JSON.stringify([row_id, k])))
    )
      continue;
    const row: Row = {
      row_id,
      fields,
      origin: last?.origin ?? p.method,
      row_revision: (last?.row_revision ?? 0) + 1,
      order: last?.order ?? rows.length + 1,
      source_refs: opts.incremental && last ? last.source_refs : item.source_refs,
    };
    if (index.has(row_id)) rows[index.get(row_id)!] = row;
    else rows.push(row);
  }
  const issues: Issue[] = opts.carryMain
    ? [...live.issues]
    : replace
      ? []
      : live.issues.filter((i) =>
          i.key ? !targets.has(JSON.stringify([i.row_id ?? null, i.key])) : opts.incremental,
        );
  for (const i of p.issues) {
    const row_id = i.candidate_id ? mapped.get(i.candidate_id) : undefined;
    if (i.candidate_id && !row_id) continue;
    if (
      i.key &&
      opts.incremental &&
      ((opts.keys && !opts.keys.includes(i.key)) ||
        !accepts(row_id ?? null, i.key) ||
        !targets.has(JSON.stringify([row_id ?? null, i.key])))
    )
      continue;
    issues.push({ ...i, ...(row_id ? { row_id } : {}) });
  }
  const coverage = opts.incremental
    ? {
        ...live.coverage,
        completed_pages: [...new Set([...live.coverage.completed_pages, ...p.coverage.completed_pages])],
        missing_ranges: [
          ...live.coverage.missing_ranges.filter(
            (g) => !g.key || !targets.has(JSON.stringify([g.row_id ?? null, g.key])),
          ),
          ...p.coverage.missing_ranges,
        ],
      }
    : { ...p.coverage, observed_rows: rows.length };
  if (opts.carryMain) {
    coverage.requested_pages = [...new Set([...live.coverage.requested_pages, ...coverage.requested_pages])];
    coverage.completed_pages = [...new Set([...live.coverage.completed_pages, ...coverage.completed_pages])];
    coverage.exclusions = [...live.coverage.exclusions, ...coverage.exclusions];
  } else if (opts.incremental) {
    coverage.exclusions = coverage.exclusions.filter(
      (e) => !e.key || !targets.has(JSON.stringify([e.row_id ?? null, e.key])),
    );
  }
  if (
    !opts.incremental &&
    !p.partial &&
    t.row_schema.length &&
    rows.length !== p.rows.length &&
    opts.keepUnmatched
  ) {
    coverage.count_status = "confirmed";
    coverage.expected_rows = rows.length;
  }
  const next: Snapshot = {
    ...encodeSnapshot(live),
    template_snapshot: t,
    binding,
    structure: t.structure,
    fields,
    rows,
    issues,
    coverage,
    deleted_rows: replace ? {} : live.deleted_rows,
    run_state: p.partial || coverage.missing_ranges.length || coverage.truncated ? "partial" : "complete",
    verified: false,
  };
  if (
    live.verified &&
    opts.incremental &&
    !replace &&
    !blockers(next).length &&
    reviewCount(next) <= reviewCount(live)
  )
    next.verified = true;
  if (!opts.allowPartial && blockers(next).length && !opts.incremental) throw new Error("PARTIAL");
  return { ...commitChange(live, next, opts.batchId), protectedCount, written };
}
