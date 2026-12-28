import { IS_DEMO_MODE, loadDemoOrders } from "./config";
import { modelArguments } from "./smartRequest";
import { ruleKey } from "./batchScope";
import { ApiError, request } from "./api";
import { cancelJob, lookupRequest, pollJob, postV2, readJob, type Job, type Pointer } from "./clientV2";
import { encodeSnapshot, uid } from "./resultReducer";
import type { JobRecord } from "./resultStore";
import type { Candidate } from "./rowAlignment";
import type { SelectionDraft } from "./selection";
import { gridFromHint, type LayoutHint } from "./tableDraft";
import { templateDefinition } from "./templateV2";
import type { Lang, TemplatePreset, LLMConfig } from "./types";
import type { Method, ResultDoc, Snapshot, Target } from "./typesV2";
import { rememberJob, type Session } from "./useDocumentImport";

export async function suggestLayout(
  doc: ResultDoc,
  p: SelectionDraft,
  lang: Lang,
  signal: AbortSignal,
  header_index?: number,
) {
  const page = doc.pages.find((a) => a.page === p.page);
  if (!page) throw new Error("REVISION_CONFLICT");
  if (IS_DEMO_MODE) {
    const { demoGrid } = await loadDemoOrders();
    return demoGrid(doc, p, lang, header_index);
  }
  const reply = await request("/api/v2/documents/" + encodeURIComponent(doc.doc_id) + "/layout", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base_revision: p.base_revision, bbox: p.box, page: p.page, header_index }),
  });
  const hint: LayoutHint = await reply.json();
  return gridFromHint(hint, p.box, p.page, page.width, page.height, lang);
}

export interface Trial {
  base: Snapshot;
  candidate: Candidate;
  job: JobRecord & { job_id: string };
  expires: number;
}
export type ExtractTarget = Target & { scope: "document" | "row" };
export interface ExtractOptions {
  preset?: TemplatePreset;
  targets?: ExtractTarget[];
  force?: boolean;
  intent?: "preview" | "full" | "incremental";
  batchId?: string;
  sampleId?: string | null;
  selectedIds?: string[];
  configRevision?: number;
  method?: Method;
  config?: LLMConfig;
  requestId?: string;
  allowPartial?: boolean;
  progress?: (job: Job<Candidate>) => void;
}
export function currentRule(d: Snapshot): TemplatePreset {
  if (!d.template_snapshot || !d.binding.template_id) throw new Error("MISSING_TEMPLATE");
  return {
    ...d.template_snapshot,
    id: d.binding.template_id,
    template_revision: d.binding.template_revision,
  };
}
function contexts(doc: Snapshot, targets?: ExtractTarget[]) {
  const ids = new Set(targets?.map((t) => t.row_id).filter(Boolean));
  if (!ids.size) return undefined;
  return doc.rows
    .filter((r) => ids.has(r.row_id))
    .map((r) => ({
      row_id: r.row_id,
      key_values: Object.fromEntries(
        (doc.template_snapshot?.row_key ?? []).flatMap((k) => {
          const v = r.fields[k]?.value;
          return v != null && !Array.isArray(v) && !r.fields[k].edited ? [[k, v]] : [];
        }),
      ),
      block_ids: [
        ...new Set(r.source_refs.flatMap((c) => (c.block_id ? [c.block_id] : (c.parent_block_ids ?? [])))),
      ],
    }));
}

/** Store a digest of the template definition, never credentials or the provider prompt. */
export async function templateDigest(rule: TemplatePreset) {
  if (!crypto.subtle) return undefined;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ruleKey(rule)));
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}
export async function runExtraction(
  session: Session,
  doc: Snapshot,
  lang: Lang,
  signal: AbortSignal,
  options: ExtractOptions = {},
): Promise<Trial> {
  const base = encodeSnapshot(doc);
  const rule = options.preset ?? currentRule(base),
    template = templateDefinition(rule);
  const method = options.method ?? template.default_method;
  if (!session.caps?.features.tables || (method === "smart" && !session.caps.features.smart_v2))
    throw new Error("METHOD_UNAVAILABLE");
  if (method === "fixed" && !template.regions.length) throw new Error("REGION_MISSING");
  const args = modelArguments(
    method,
    options.config,
    options.configRevision ?? 0,
    Object.keys(base.text_revision_by_page).length,
  );
  const request_id = options.requestId ?? uid("extract");
  const { targets, batchId, force, allowPartial, intent = "preview" } = options;
  const record: JobRecord = {
    operation: "extract",
    session_id: base.session_id,
    request_id,
    doc_id: base.doc_id,
    base_revision: base.base_revision,
    template_revision: rule.template_revision ?? 1,
    result_revision: base.result_revision,
    targets,
    force,
    method,
    intent,
    status: "pending",
    batch_id: batchId,
    template_id: rule.id,
    template_fingerprint: await templateDigest(rule),
    provider_config_revision: options.configRevision ?? 0,
    sample_id: options.sampleId ?? undefined,
    selected_ids: options.selectedIds,
    allow_partial: !!allowPartial,
    created: Date.now(),
  };
  const save = (j: JobRecord) => (session.db.current ? rememberJob(session, j) : Promise.resolve());
  if (signal.aborted) throw new Error("ABORTED");
  await session.claim(record, base);
  let sent = false;
  function abandon() {
    if (sent)
      void (async () => {
        const id = record.job_id ?? (await lookupRequest(request_id)).job_id;
        if (id) await cancelJob(id);
      })().catch(() => {});
  }
  signal.addEventListener("abort", abandon, { once: true });
  try {
    if (signal.aborted) throw new Error("ABORTED");
    sent = true;
    const pointer = await postV2<Pointer>(
      "/extract",
      {
        doc_id: base.doc_id,
        request_id,
        template,
        method,
        intent,
        lang,
        ...args,
        template_revision: record.template_revision,
        base_revision: base.base_revision,
        targets,
        row_context: contexts(base, targets),
        skip_edited: !force,
        allow_partial: !!allowPartial,
      },
      signal,
    );
    record.job_id = pointer.job_id;
    record.status = pointer.status;
    await save(record);
    const reply = await pollJob<Candidate>(pointer.job_id, signal, options.progress);
    if (signal.aborted) throw new Error("ABORTED");
    if (reply.error) throw new ApiError(reply.error.code, reply.error.message);
    if (!reply.result || !reply.expires_at || reply.candidate !== "staged")
      throw new Error(reply.status === "cancelled" ? "ABORTED" : "CANDIDATE_EXPIRED");
    const job = { ...record, status: "staged", job_id: pointer.job_id };
    await save(job);
    return { base, candidate: reply.result, expires: reply.expires_at * 1000, job };
  } catch (e) {
    const uncertain = e instanceof ApiError && ["NETWORK_ERROR", "REQUEST_UNKNOWN"].includes(e.code);
    record.status = signal.aborted ? "cancelled" : uncertain ? "unknown" : "failed";
    await save(record).catch(() => {});
    throw e;
  } finally {
    signal.removeEventListener("abort", abandon);
  }
}

export async function validateTrial(trial: Trial, signal?: AbortSignal) {
  if (Date.now() >= trial.expires) throw new Error("CANDIDATE_EXPIRED");
  const current = await readJob<Candidate>(trial.job.job_id, signal);
  if (
    current.candidate !== "staged" ||
    current.doc_id !== trial.base.doc_id ||
    current.result?.base_revision !== trial.base.base_revision
  )
    throw new Error("CANDIDATE_EXPIRED");
}

export async function retireTrial(session: Session, trial: Trial, applied = false) {
  if (applied) await session.writes.current;
  if (!applied && !session.unsaved.current.has(trial.base.doc_id) && session.db.current) {
    await rememberJob(session, { ...trial.job, status: "discarded" }).catch(() => {});
  }
  await cancelJob(trial.job.job_id).catch(() => {});
}
