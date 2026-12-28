import { lookupRequest, postV2 } from "./clientV2";
import { uid } from "./resultReducer";
import { designView, type DesignResponse } from "./schemaDesign";
import type { SelectionDraft } from "./selection";
import { modelArguments, type ModelAccess } from "./smartRequest";
import type { DocState, Lang } from "./types";
import type { Structure } from "./typesV2";
import { rememberJob, type Session } from "./useDocumentImport";

type Options = {
  sample?: DocState;
  area?: SelectionDraft;
  hint: Structure | "auto";
  prompt: string;
  max: number;
  keys: string[];
  lang: Lang;
};

export async function generateDesign(
  session: Session,
  model: ModelAccess,
  opts: Options,
  signal: AbortSignal,
) {
  const { sample, area, hint, prompt, max, keys, lang } = opts;
  if (!model.enabled || !model.config) throw new Error("METHOD_UNAVAILABLE");
  if (
    sample &&
    (sample.active_job_id ||
      (area && (sample.doc_id !== area.doc_id || sample.base_revision !== area.base_revision)))
  )
    throw new Error("REVISION_CONFLICT");
  const { llm_config } = modelArguments("smart", model.config, model.revision, 1);
  const request_id = uid("design");
  const record = {
    request_id,
    doc_id: sample?.doc_id ?? "",
    base_revision: sample?.base_revision,
    session_id: session.sessionId,
    operation: "generate",
    status: "pending",
    method: "smart",
    provider_config_revision: model.revision,
    created: Date.now(),
  };
  if (session.db.current) await rememberJob(session, record);
  if (signal.aborted) throw new Error("ABORTED");
  const start = performance.now();
  const result = await postV2<DesignResponse>(
    "/schemas/generate",
    {
      request_id,
      doc_id: sample?.doc_id,
      base_revision: sample?.base_revision,
      prompt,
      lang,
      structure_hint: hint,
      selection: area ? { page: area.page, bbox: area.box, block_ids: area.ids } : undefined,
      existing_keys: keys,
      max_fields: max,
      llm_config,
      provider_config_revision: model.revision,
    },
    signal,
  );
  if (session.db.current) await rememberJob(session, { ...record, status: "draft" }).catch(() => {});
  return designView(result, model.config.model, Math.round(performance.now() - start));
}

/** Reopening a draft is read-only, including after a lost response. */
export async function recoverDesign(session: Session, model: ModelAccess, signal: AbortSignal) {
  const records = await session.db.current?.jobs(session.sessionId);
  const latest = records
    ?.filter((j) => j.operation === "generate" && j.provider_config_revision === model.revision)
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))[0];
  if (!latest) throw new Error("CANDIDATE_EXPIRED");
  const result = await lookupRequest<DesignResponse>(latest.request_id, signal);
  if (result.operation !== "generate" || !result.receipt || (result.receipt.doc_id ?? "") !== latest.doc_id)
    throw new Error("CANDIDATE_EXPIRED");
  return { draft: designView(result.receipt, model.config?.model ?? "", 0), sample: latest.doc_id || null };
}
