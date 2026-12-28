import { encodeSnapshot } from "./resultReducer.ts";
import type { Trial } from "./extraction";
import type { JobRecord } from "./resultStore";
import type { Candidate } from "./rowAlignment";
import type { Snapshot } from "./typesV2";

export interface ReceiptReader {
  lookup: (key: string) => Promise<{ operation: string; doc_id?: string; job_id?: string }>;
  inspect: (
    id: string,
  ) => Promise<{
    job_id: string;
    doc_id: string;
    operation: string;
    status: string;
    candidate?: string;
    result?: Candidate;
    expires_at?: number;
  }>;
}
export type Recovered = {
  status:
    | "staged"
    | "stale"
    | "running"
    | "unknown"
    | "applied"
    | "cancelled"
    | "expired"
    | "failed"
    | "discarded";
  trial?: Trial;
  job: JobRecord;
  candidate?: Candidate;
};
export function pendingExtraction(j: JobRecord) {
  return (
    j.operation === "extract" &&
    !["applied", "cancelled", "discarded", "expired", "failed"].includes(j.status)
  );
}

/** Deliberately accepts only GET operations. Recovery never has access to submission credentials. */
export async function recoverRequest(
  original: JobRecord,
  doc: Snapshot | undefined,
  digest: string | undefined,
  read: ReceiptReader,
  configRevision = 0,
): Promise<Recovered> {
  let job = original;
  if (!pendingExtraction(job)) return { job, status: job.status as Recovered["status"] };
  try {
    const receipt = await read.lookup(job.request_id);
    if (
      receipt.operation !== "extract" ||
      !receipt.job_id ||
      (receipt.doc_id && receipt.doc_id !== job.doc_id) ||
      (job.job_id && job.job_id !== receipt.job_id)
    )
      return { job, status: "unknown" };
    const job_id = receipt.job_id;
    job = { ...job, job_id };
    const reply = await read.inspect(job_id);
    if (reply.operation !== "extract" || reply.job_id !== job_id || reply.doc_id !== job.doc_id)
      return { job, status: "unknown" };
    if (reply.status === "queued" || reply.status === "running") return { job, status: "running" };
    if (reply.status === "failed" || reply.status === "cancelled") return { job, status: reply.status };
    if (reply.candidate === "discarded") return { job, status: "discarded" };
    if (
      !reply.result ||
      reply.candidate !== "staged" ||
      !reply.expires_at ||
      reply.expires_at * 1000 <= Date.now()
    )
      return { job, status: "expired" };
    const candidate = reply.result;
    if (
      (job.method === "smart" && (job.provider_config_revision ?? 0) !== configRevision) ||
      !digest ||
      digest !== job.template_fingerprint ||
      !doc ||
      job.session_id !== doc.session_id ||
      job.doc_id !== doc.doc_id ||
      doc.result_revision !== job.result_revision ||
      doc.base_revision !== job.base_revision ||
      candidate.doc_id !== doc.doc_id ||
      candidate.base_revision !== doc.base_revision ||
      candidate.template_revision !== job.template_revision ||
      candidate.method !== job.method
    )
      return { job, status: "stale", candidate };
    return {
      job,
      status: "staged",
      trial: {
        base: encodeSnapshot(doc),
        job: { ...job, job_id, status: "staged" },
        expires: reply.expires_at * 1000,
        candidate,
      },
    };
  } catch (e) {
    const expired = e && typeof e === "object" && "code" in e && e.code === "CANDIDATE_EXPIRED";
    return { job, status: expired ? "expired" : "unknown" };
  }
}

type ReadingReceipt = {
  operation: string;
  doc_id: string;
  job_id?: string;
  candidate?: string;
  status: string;
};
type LayerReceipt = import("./documentV2").LayerChange & { doc_id: string };
/** An id map only applies to the immediately preceding text layer. Gaps require manual review. */
export async function recoverLayer(
  doc: Snapshot,
  revision: number,
  jobs: JobRecord[],
  lookup: (id: string) => Promise<{ operation: string; doc_id: string; receipt?: LayerReceipt }>,
) {
  if (revision !== doc.base_revision + 1) return;
  for (const j of jobs) {
    if (
      j.session_id !== doc.session_id ||
      j.doc_id !== doc.doc_id ||
      j.base_revision !== doc.base_revision ||
      !["apply", "undo"].includes(j.operation)
    )
      continue;
    const response = await lookup(j.request_id).catch(() => null);
    if (
      response?.operation === j.operation &&
      response.doc_id === doc.doc_id &&
      response.receipt?.doc_id === doc.doc_id &&
      response.receipt.revision === revision
    )
      return response.receipt;
  }
}

export async function recognitionPointers(
  docs: Snapshot[],
  jobs: JobRecord[],
  lookup: (id: string) => Promise<ReadingReceipt>,
) {
  const selected = new Map<string, JobRecord & { job_id: string }>();
  const byId = new Map(docs.map((d) => [d.doc_id, d]));
  for (const j of [...jobs].sort((a, b) => (b.created ?? 0) - (a.created ?? 0))) {
    const d = byId.get(j.doc_id);
    if (
      !d ||
      j.operation !== "recognize" ||
      j.session_id !== d.session_id ||
      j.base_revision !== d.base_revision ||
      j.result_revision == null ||
      selected.has(j.doc_id) ||
      ["applied", "cancelled", "failed", "expired", "discarded"].includes(j.status)
    )
      continue;
    const reply = await lookup(j.request_id).catch(() => null);
    if (
      reply?.operation !== "recognize" ||
      reply.doc_id !== d.doc_id ||
      !reply.job_id ||
      (j.job_id && j.job_id !== reply.job_id) ||
      !(reply.candidate === "staged" || ["queued", "running"].includes(reply.status))
    )
      continue;
    selected.set(j.doc_id, { ...j, job_id: reply.job_id });
  }
  return [...selected.values()];
}
