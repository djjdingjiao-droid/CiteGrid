import { sameRule, validateTarget, type BatchPlan } from "./batchScope.ts";
import {
  blockers,
  confirmed,
  encodeSnapshot,
  isV2,
  restoreUndo,
  uid,
  validateSums,
} from "./resultReducer.ts";
import { mergeCandidate, type AcceptOptions } from "./rowAlignment.ts";
import type { Trial } from "./extraction";
import type { BatchRecord } from "./resultStore";
import type { DocState } from "./types";
import type { Cell, Cells, Snapshot, UndoEntry } from "./typesV2";

export type BatchTrial = Trial & { batch_id: string };
export type Outcome = "committed" | "partial" | "conflict" | "failed" | "skipped" | "cancelled";
export interface Report {
  doc_id: string;
  status: Outcome;
  rows: number;
  protectedCount: number;
  code?: string;
  held?: BatchTrial;
}
type Confirm = Pick<AcceptOptions, "allowPartial" | "allowZero" | "assignments" | "keepUnmatched">;
export type Changes = ReturnType<typeof mergeCandidate>;
export interface BatchIO {
  get: (id: string) => DocState | undefined;
  check?: () => void;
  extract: (base: Snapshot, key: string, intent: "preview" | "full", signal: AbortSignal) => Promise<Trial>;
  validate: (trial: Trial, signal?: AbortSignal) => Promise<void>;
  commit: (change: Changes, trial: Trial, record: BatchRecord, signal: AbortSignal) => Promise<void>;
  release: (trial: Trial, applied: boolean) => Promise<void>;
  onProgress?: (id: string, report?: Report) => void;
  record?: (record: BatchRecord) => Promise<void>;
}
export const failedIds = (results: Report[]) =>
  results.filter((r) => r.status === "failed").map((r) => r.doc_id);
const conflicts = new Set([
  "LAYOUT_MISMATCH",
  "ROW_CONFLICT",
  "REVISION_CONFLICT",
  "EMPTY_REQUIRES_CONFIRMATION",
  "PARTIAL",
  "PARTIAL_REPLACEMENT",
  "CANDIDATE_EXPIRED",
  "JOB_CONFLICT",
  "SAVE_FAILED",
  "REQUEST_UNKNOWN",
  "NETWORK_ERROR",
  "REPLACEMENT_REQUIRES_PREVIEW",
  "CONSENT_REQUIRED",
  "INVALID_CANDIDATE",
]);
export function failureCode(e: unknown) {
  if (e && typeof e === "object" && "code" in e && typeof e.code === "string") return e.code;
  return e instanceof Error && /^[A-Z_0-9]+$/.test(e.message) ? e.message : "EXTRACTION_FAILED";
}
function sameBase(plan: BatchPlan, t: BatchTrial) {
  const { base, candidate } = t;
  const target = plan.per_doc_baselines[base.doc_id];
  const b = target?.base;
  if (
    target?.targets &&
    (JSON.stringify(target.targets) !== JSON.stringify(t.job.targets) ||
      !!t.job.force !== (plan.sync_mode === "force"))
  )
    throw new Error("REVISION_CONFLICT");
  if (
    !b ||
    t.batch_id !== plan.batch_id ||
    base.session_id !== plan.session_id ||
    b.result_revision !== base.result_revision ||
    b.base_revision !== base.base_revision ||
    JSON.stringify(base.binding) !== JSON.stringify(b.binding) ||
    t.job.doc_id !== b.doc_id ||
    candidate.doc_id !== b.doc_id ||
    candidate.method !== plan.method ||
    (t.job.method !== undefined && t.job.method !== plan.method) ||
    (t.job.provider_config_revision !== undefined &&
      t.job.provider_config_revision !== plan.provider_config_revision) ||
    candidate.template_revision !== plan.template_snapshot.template_revision
  )
    throw new Error("REVISION_CONFLICT");
  if (Date.now() >= t.expires) throw new Error("CANDIDATE_EXPIRED");
}
async function dispatch(
  p: BatchPlan,
  id: string,
  io: BatchIO,
  intent: "preview" | "full",
  signal: AbortSignal,
) {
  if (signal.aborted) throw new Error("ABORTED");
  io.check?.();
  validateTarget(p, io.get(id));
  const { base } = p.per_doc_baselines[id];
  const result = await io.extract(base, uid("extract"), intent, signal);
  const trial = { ...result, batch_id: p.batch_id };
  try {
    if (signal.aborted) throw new Error("ABORTED");
    sameBase(p, trial);
    return trial;
  } catch (e) {
    await io.release(trial, false).catch(() => {});
    throw e;
  }
}
export async function previewTarget(plan: BatchPlan, id: string, io: BatchIO, signal: AbortSignal) {
  if (!plan.selected_ids.includes(id)) throw new Error("NO_TARGETS");
  return dispatch(plan, id, io, "preview", signal);
}

export function versionPatch(before: Snapshot, after: Snapshot, undo: UndoEntry, whole: boolean) {
  undo.whole = whole;
  if (whole) return;
  const written: NonNullable<UndoEntry["written"]> = [];
  const oldRows = new Map(before.rows.map((r) => [r.row_id, r.fields]));
  function record(rowId: string | null, fields: Cells, old?: Cells) {
    for (const [key, c] of Object.entries(fields)) {
      const prev = old?.[key];
      if (!prev || prev.cell_revision !== c.cell_revision || prev.evidence_revision !== c.evidence_revision)
        written.push([rowId, key, c.cell_revision, c.evidence_revision]);
    }
  }
  record(null, after.fields, before.fields);
  for (const row of after.rows) record(row.row_id, row.fields, oldRows.get(row.row_id));
  undo.written = written;
}
export function acceptTrial(p: BatchPlan, t: BatchTrial, live: Snapshot, confirm: Confirm = {}) {
  sameBase(p, t);
  const { base, replace, targets } = p.per_doc_baselines[t.base.doc_id];
  const same = sameRule(base, p.template_snapshot);
  if (
    !same &&
    (t.candidate.partial ||
      t.candidate.coverage.truncated ||
      t.candidate.coverage.missing_ranges.length ||
      t.candidate.issues.some((i) => !i.resolution && i.severity === "block"))
  ) {
    throw new Error(
      t.candidate.issues.some((i) => i.code === "LAYOUT_MISMATCH")
        ? "LAYOUT_MISMATCH"
        : "PARTIAL_REPLACEMENT",
    );
  }
  if (
    live.verified !== base.verified ||
    (!same && live.result_revision !== base.result_revision) ||
    JSON.stringify(live.template_snapshot) !== JSON.stringify(base.template_snapshot)
  )
    throw new Error("REVISION_CONFLICT");
  if (confirm.allowZero && live.result_revision !== base.result_revision)
    throw new Error("REVISION_CONFLICT");
  const changes = mergeCandidate(live, base, t.candidate, {
    ...confirm,
    replace,
    targets,
    keys: p.sync_keys,
    incremental: !!targets,
    force: p.sync_mode === "force",
    preset: same ? undefined : p.template_snapshot,
    batchId: p.batch_id,
  });
  if (!same && blockers(changes.next).length) throw new Error("PARTIAL_REPLACEMENT");
  versionPatch(live, changes.next, changes.undo, !same || (!!confirm.allowZero && !!base.rows.length));
  return changes;
}

function summary(p: BatchPlan, r: Report): BatchRecord {
  return {
    session_id: p.session_id,
    batch_id: p.batch_id,
    created: p.created,
    sample_id: p.sample_id ?? "",
    doc_id: r.doc_id,
    status: r.status,
    rows: r.rows,
    skipped: r.protectedCount,
    code: r.code,
    sync_keys: p.sync_keys,
    sync_mode: p.sync_mode,
    template_id: p.template_snapshot.id,
    method: p.method,
    template_revision: p.template_snapshot.template_revision,
  };
}
export async function commitTrial(
  plan: BatchPlan,
  t: BatchTrial,
  io: BatchIO,
  signal: AbortSignal,
  options: Confirm = {},
  validated = false,
) {
  if (!validated) await io.validate(t, signal);
  if (signal.aborted) throw new Error("ABORTED");
  io.check?.();
  const d = io.get(t.base.doc_id);
  if (!isV2(d) || d.active_job_id || d.sourceStatus !== plan.per_doc_baselines[d.doc_id]?.sourceStatus)
    throw new Error("REVISION_CONFLICT");
  const changes = acceptTrial(plan, t, d, options);
  const report: Report = {
    doc_id: d.doc_id,
    rows: t.candidate.rows.length,
    protectedCount: changes.protectedCount,
    status: changes.next.run_state === "partial" || blockers(changes.next).length ? "partial" : "committed",
  };
  await io.commit(changes, t, summary(plan, report), signal);
  await io.release(t, true).catch(() => {});
  return report;
}

/** No background expansion. A trial can only be consumed by its original immutable plan. */
export async function runBatch(
  p: BatchPlan,
  trial: BatchTrial,
  io: BatchIO,
  signal: AbortSignal,
  approved: Confirm = {},
): Promise<Report[]> {
  if (!signal.aborted) {
    sameBase(p, trial);
    io.check?.();
    for (const id of p.selected_ids) validateTarget(p, io.get(id));
    // No requests for other documents when the preview is unusable.
    acceptTrial(p, trial, trial.base, approved);
    await io.validate(trial, signal);
  }
  const preview = trial.base.doc_id;
  const order = [preview, ...p.selected_ids.filter((id) => id !== preview)];
  const outcomes = new Map<string, Report>();
  let next = 0;
  async function work() {
    while (next < order.length) {
      const id = order[next++];
      const first = id === preview;
      let t = first ? trial : undefined;
      let report: Report;
      try {
        if (signal.aborted) throw new Error("ABORTED");
        io.onProgress?.(id);
        if (!t) t = await dispatch(p, id, io, "full", signal);
        report = await commitTrial(p, t, io, signal, first ? approved : {}, first);
      } catch (e) {
        const code = signal.aborted ? "ABORTED" : failureCode(e);
        const held = !!t && ["ROW_CONFLICT", "EMPTY_REQUIRES_CONFIRMATION", "PARTIAL"].includes(code);
        report = {
          doc_id: id,
          status: code === "ABORTED" ? "cancelled" : conflicts.has(code) ? "conflict" : "failed",
          code,
          rows: 0,
          protectedCount: 0,
          ...(held ? { held: t } : {}),
        };
        if (t && !held) await io.release(t, false).catch(() => {});
        await io.record?.(summary(p, report)).catch(() => {});
      }
      outcomes.set(id, report);
      io.onProgress?.(id, report);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, order.length) }, work));
  return p.selected_ids.map((id) => outcomes.get(id)!);
}

function reverted(old: Cell, current: Cell): Cell {
  const cell_revision = current.cell_revision + 1;
  const evidence_revision = current.evidence_revision + 1;
  return {
    ...old,
    cell_revision,
    evidence_revision,
    confirmed_revision: confirmed(old)
      ? { ...old.confirmed_revision!, cell_revision, evidence_revision }
      : null,
  };
}
export function restoreBatch(current: Snapshot, u: UndoEntry) {
  const old = u.before;
  if (
    !u.batch_id ||
    current.undo.batch !== u.id ||
    current.doc_id !== old.doc_id ||
    current.session_id !== old.session_id ||
    current.base_revision !== old.base_revision
  )
    throw new Error("REVISION_CONFLICT");
  if (current.result_revision === u.after_revision) {
    const next: Snapshot = restoreUndo(current, u);
    next.undo = { recognition: next.undo.recognition };
    return { next, skipped: 0 };
  }
  if (
    u.whole ||
    !u.written ||
    current.verified ||
    JSON.stringify(old.binding) !== JSON.stringify(current.binding) ||
    JSON.stringify(current.template_snapshot) !== JSON.stringify(old.template_snapshot)
  )
    throw new Error("REVISION_CONFLICT");

  // Partial undo only touches the cells this job actually changed. Deleted rows stay deleted.
  const next = structuredClone(encodeSnapshot(current));
  const rows = new Map(next.rows.map((r) => [r.row_id, r]));
  const previous = new Map(old.rows.map((r) => [r.row_id, r]));
  const added = new Set([...rows.keys()].filter((id) => !previous.has(id)));
  const remove = new Set<string>();
  const unsafe = new Set<string>();
  const restored = new Set<string>();
  let skipped = 0;
  for (const [row_id, key, cv, ev] of u.written) {
    const fields = row_id ? rows.get(row_id)?.fields : next.fields;
    const cell = fields?.[key];
    if (!fields || !cell || cell.cell_revision !== cv || cell.evidence_revision !== ev) {
      skipped++;
      if (row_id) unsafe.add(row_id);
      continue;
    }
    if (row_id && added.has(row_id)) {
      remove.add(row_id);
      continue;
    }
    const prior = row_id ? previous.get(row_id)?.fields[key] : old.fields[key];
    if (!prior) {
      skipped++;
      continue;
    }
    fields[key] = reverted(prior, cell);
    restored.add(JSON.stringify([row_id, key]));
  }
  for (const id of unsafe) remove.delete(id);
  if (!restored.size && !remove.size) throw new Error("REVISION_CONFLICT");
  next.rows = next.rows
    .filter((r) => !remove.has(r.row_id))
    .map((row, index) => {
      const before = previous.get(row.row_id);
      if (!before || !Object.keys(row.fields).some((key) => restored.has(JSON.stringify([row.row_id, key]))))
        return { ...row, order: index + 1 };
      return {
        ...row,
        order: index + 1,
        row_revision: row.row_revision + 1,
        source_refs: unsafe.has(row.row_id)
          ? Object.values(row.fields).flatMap((c) => c.citations)
          : before.source_refs,
      };
    });
  for (const id of remove) next.deleted_rows[id] = current.result_revision + 1;
  const changed = (x: { row_id?: string; key?: string }) =>
    !!(
      (x.row_id && remove.has(x.row_id)) ||
      (x.key && restored.has(JSON.stringify([x.row_id ?? null, x.key])))
    );
  next.issues = [...next.issues.filter((i) => !changed(i)), ...old.issues.filter(changed)];
  const coverage = next.coverage;
  coverage.exclusions = [
    ...coverage.exclusions.filter((x) => !changed(x)),
    ...old.coverage.exclusions.filter(changed),
  ];
  coverage.missing_ranges = [
    ...coverage.missing_ranges.filter((x) => !changed(x)),
    ...old.coverage.missing_ranges.filter(changed),
  ];
  coverage.observed_rows = next.rows.length;
  if (coverage.expected_rows != null)
    coverage.expected_rows = Math.max(0, coverage.expected_rows - remove.size);
  next.run_state = coverage.missing_ranges.length || coverage.truncated ? "partial" : "complete";
  next.verified = false;
  next.undo = { recognition: next.undo.recognition };
  next.result_revision++;
  return { next: validateSums(next, current), skipped };
}
