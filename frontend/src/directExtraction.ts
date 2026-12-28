/** v0.2 single-record commands keep their one-click behavior with a v2 receipt and undo. */
import { ApiError } from "./api";
import { operationMessage } from "./clientV2";
import { retireTrial, runExtraction, validateTrial, type Trial } from "./extraction";
import { isV2 } from "./resultReducer";
import { mergeCandidate } from "./rowAlignment";
import type { ModelAccess } from "./smartRequest";
import type { Lang, LLMConfig } from "./types";
import type { ResultDoc } from "./typesV2";
import type { Session, Workspace } from "./useDocumentImport";

export type DirectRun = (
  doc: ResultDoc,
  config: LLMConfig,
  signal: AbortSignal,
  keys?: string[],
  force?: boolean,
) => Promise<void>;
export async function directExtraction(
  session: Session,
  w: Workspace,
  lang: Lang,
  model: ModelAccess,
  getModel: () => ModelAccess,
  doc: ResultDoc,
  config: LLMConfig,
  signal: AbortSignal,
  keys?: string[],
  force = false,
) {
  const incremental = !!keys;
  let trial: Trial | undefined;
  let applied = false;
  try {
    if (
      !model.config ||
      model.config.base_url !== config.base_url ||
      model.config.api_key !== config.api_key ||
      model.config.model !== config.model
    )
      throw new Error("REVISION_CONFLICT");
    if (!doc.template_snapshot || doc.structure !== "single") throw new Error("MISSING_TEMPLATE");
    trial = await runExtraction(session, doc, lang, signal, {
      config,
      method: "smart",
      configRevision: model.revision,
      intent: incremental ? "incremental" : "full",
      targets: keys?.map((key) => ({ key, scope: "document", row_id: null })),
      force,
    });
    await validateTrial(trial, signal);
    const live = w.docsRef.current.find((d) => d.doc_id === doc.doc_id);
    if (!isV2(live) || model.revision !== getModel().revision) throw new Error("REVISION_CONFLICT");
    const { next, undo } = mergeCandidate(live, trial.base, trial.candidate, {
      incremental,
      keys,
      force,
      allowPartial: true,
    });
    await session.commitAtomic(live, next, { undo, job: { ...trial.job, status: "applied" }, signal });
    applied = true;
  } catch (e) {
    if (signal.aborted) throw new ApiError("ABORTED", "Cancelled");
    throw new ApiError(
      e instanceof ApiError ? e.code : e instanceof Error ? e.message : "EXTRACTION_FAILED",
      operationMessage(e, lang === "zh"),
    );
  } finally {
    if (trial) await retireTrial(session, trial, applied);
  }
}
