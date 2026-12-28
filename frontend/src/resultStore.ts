/** One transaction per document. Keep networking and inference outside the lock. */
import { decodeSnapshot, encodeSnapshot } from "./resultReducer.ts";
import type { Snapshot, UndoEntry } from "./typesV2";

const stores = ["results_v2", "undo_v2", "jobs_v2", "batches_v2"] as const;
type Store = (typeof stores)[number];

export interface JobRecord {
  session_id: string;
  request_id: string;
  doc_id: string;
  operation: string;
  status: string;
  job_id?: string;
  base_revision?: number;
  template_revision?: number;
  result_revision?: number;
  method?: string;
  intent?: string;
  targets?: import("./extraction").ExtractTarget[];
  force?: boolean;
  batch_id?: string;
  provider_config_revision?: number;
  template_id?: string;
  template_fingerprint?: string;
  allow_partial?: boolean;
  sample_id?: string;
  selected_ids?: string[];
  created?: number;
  import_index?: number;
  filename?: string;
  queue_order?: number;
}
export interface BatchRecord {
  session_id: string;
  batch_id: string;
  doc_id: string;
  sample_id: string;
  status: string;
  rows: number;
  skipped: number;
  created: number;
  sync_keys?: string[];
  sync_mode?: import("./incremental").SyncMode;
  code?: string;
  template_id?: string;
  template_revision?: number;
  method?: "fixed" | "smart";
}
export interface CommitOptions {
  undo?: UndoEntry;
  batchUndo?: UndoEntry;
  job?: JobRecord;
  batch?: BatchRecord;
  signal?: AbortSignal;
}
function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function jobData(j: JobRecord) {
  const {
    session_id,
    request_id,
    doc_id,
    operation,
    status,
    job_id,
    base_revision,
    template_revision,
    result_revision,
    method,
    intent,
    targets,
    force,
    batch_id,
    provider_config_revision,
    template_id,
    template_fingerprint,
    allow_partial,
    sample_id,
    selected_ids,
    created,
    queue_order,
    import_index,
    filename,
  } = j;
  return {
    session_id,
    request_id,
    doc_id,
    operation,
    status,
    job_id,
    base_revision,
    template_revision,
    result_revision,
    method,
    intent,
    targets,
    force,
    batch_id,
    provider_config_revision,
    template_id,
    template_fingerprint,
    allow_partial,
    sample_id,
    selected_ids,
    created,
    queue_order,
    import_index,
    filename,
  };
}

interface Claim {
  session_id: string;
  doc_id: string;
  request_id: string;
  batch_id?: string;
  claim: true;
}
const released = (status: string) =>
  ["applied", "failed", "discarded", "cancelled", "expired"].includes(status);
const claimKey = (sid: string, id: string) => [sid, "claim", id];

export async function openResultStore(factory: IDBFactory = indexedDB) {
  const opening = factory.open("citegrid_workspace", 1);
  opening.onupgradeneeded = () => {
    for (const name of stores) opening.result.createObjectStore(name);
  };
  const db = await read(opening);
  db.onversionchange = () => db.close();
  function get(name: Store, key: IDBValidKey) {
    return read(db.transaction(name).objectStore(name).get(key));
  }
  function all(name: Store) {
    return read(db.transaction(name).objectStore(name).getAll());
  }

  /** Keep CAS and writes in IDB callbacks, including on Safari. */
  function write(
    sid: string,
    id: string,
    expected: number | null,
    update: (tx: IDBTransaction, old?: Snapshot, claim?: Claim) => void,
  ) {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction([...stores], "readwrite");
      let reason: unknown;
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(reason ?? tx.error ?? new Error("SAVE_FAILED"));
      const lock = tx.objectStore("jobs_v2").get(claimKey(sid, id));
      const check = tx.objectStore("results_v2").get([sid, id]);
      check.onsuccess = () => {
        try {
          const old = check.result;
          if (old?.deleted || (old?.result_revision ?? null) !== expected)
            throw new Error("REVISION_CONFLICT");
          update(tx, old, lock.result);
        } catch (error) {
          reason = error;
          tx.abort();
        }
      };
    });
  }
  return {
    close() {
      db.close();
    },
    async readAll() {
      const results: Snapshot[] = [];
      const invalid: string[] = [];
      const unavailable: Pick<Snapshot, "session_id" | "doc_id">[] = [];
      const tx = db.transaction("results_v2");
      const store = tx.objectStore("results_v2");
      const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
      values.forEach((s, i) => {
        // Always use the actual key. A corrupt value may have no usable ID.
        const key = keys[i];
        if (!Array.isArray(key) || key.length !== 2 || !key.every((v) => typeof v === "string")) {
          invalid.push("invalid-key");
          return;
        }
        const [session_id, doc_id] = key as [string, string];
        if (s?.deleted !== true) {
          try {
            const item = decodeSnapshot(s);
            if (item.doc_id !== doc_id || item.session_id !== session_id) throw new Error("CORRUPT_SNAPSHOT");
            results.push(item);
            return;
          } catch {
            invalid.push(doc_id);
          }
        }
        unavailable.push({ session_id, doc_id });
      });
      return { results: results.sort((a, b) => a.queue_order - b.queue_order), invalid, unavailable };
    },
    async load(sid: string) {
      const { results, invalid } = await this.readAll();
      if (invalid.length) throw new Error("CORRUPT_SNAPSHOT");
      return results.filter((s) => s.session_id === sid);
    },
    async revision(sid: string, id: string) {
      return (await get("results_v2", [sid, id]))?.result_revision ?? null;
    },
    async undo(sid: string, id: string, undoId: string): Promise<UndoEntry | undefined> {
      const entry: UndoEntry | undefined = await get("undo_v2", [sid, id, undoId]);
      if (!entry) return;
      const before = decodeSnapshot(entry.before);
      if (
        entry.id !== undoId ||
        before.doc_id !== id ||
        before.session_id !== sid ||
        !Number.isSafeInteger(entry.after_revision) ||
        entry.after_revision <= before.result_revision
      )
        throw new Error("CORRUPT_SNAPSHOT");
      return { ...entry, before };
    },
    async jobs(sid: string): Promise<JobRecord[]> {
      return (await all("jobs_v2")).filter((item) => !item.claim && item.session_id === sid);
    },
    async batches(sid: string): Promise<BatchRecord[]> {
      return (await all("batches_v2")).filter((item) => item.session_id === sid);
    },
    async recordBatch(item: BatchRecord) {
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction("batches_v2", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("SAVE_FAILED"));
        const history = tx.objectStore("batches_v2");
        const key = [item.session_id, item.batch_id, item.doc_id];
        const req = history.get(key);
        req.onsuccess = () => {
          if (!["committed", "partial", "undone"].includes(req.result?.status)) history.put(item, key);
        };
      });
    },
    async claim(job: JobRecord, base: Snapshot) {
      const { session_id: sid, doc_id: id, request_id, batch_id } = job;
      if (
        base.session_id !== sid ||
        base.doc_id !== id ||
        job.result_revision !== base.result_revision ||
        base.base_revision !== job.base_revision
      )
        throw new Error("REVISION_CONFLICT");
      return write(sid, id, base.result_revision, (tx, old, lock) => {
        if (
          !old ||
          old.base_revision !== base.base_revision ||
          JSON.stringify(old.binding) !== JSON.stringify(base.binding)
        )
          throw new Error("REVISION_CONFLICT");
        if (lock) throw new Error("JOB_CONFLICT");
        const jobs = tx.objectStore("jobs_v2");
        jobs.add({ claim: true, session_id: sid, doc_id: id, request_id, batch_id }, claimKey(sid, id));
        jobs.add(jobData(job), [sid, request_id]);
      });
    },
    async recordJob(job: JobRecord) {
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction("jobs_v2", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error("SAVE_FAILED"));
        const jobs = tx.objectStore("jobs_v2");
        const key = [job.session_id, job.request_id];
        if (job.operation !== "extract") {
          jobs.put(jobData(job), key);
          return;
        }
        const own = claimKey(job.session_id, job.doc_id);
        const lock = jobs.get(own);
        const prev = jobs.get(key);
        prev.onsuccess = () => {
          if (released(prev.result?.status)) return;
          if (!prev.result && !lock.result) return; // Deleted results cannot be resurrected by a late response.
          if (lock.result?.request_id === job.request_id && released(job.status)) jobs.delete(own);
          jobs.put(jobData(job), key);
        };
      });
    },
    async commit(d: Snapshot, expected: number | null, opts: CommitOptions = {}) {
      const s = decodeSnapshot(encodeSnapshot(d));
      if (expected != null && s.result_revision <= expected) throw new Error("REVISION_CONFLICT");
      const { session_id: sid, doc_id: id } = s;
      return write(sid, id, expected, (tx, old, lock) => {
        if (opts.signal?.aborted) throw new Error("ABORTED");
        if (opts.job?.operation === "extract") {
          if (
            lock?.request_id !== opts.job.request_id ||
            lock?.batch_id !== opts.job.batch_id ||
            opts.job.status !== "applied" ||
            opts.batch?.batch_id !== opts.job.batch_id ||
            opts.job.base_revision !== old?.base_revision ||
            JSON.stringify(opts.undo?.before.binding) !== JSON.stringify(old?.binding) ||
            opts.undo?.before.result_revision !== expected
          )
            throw new Error("JOB_CONFLICT");
          tx.objectStore("jobs_v2").delete(claimKey(sid, id));
        }
        const history = tx.objectStore("undo_v2");
        for (const prev of [old?.undo.last, old?.undo.batch]) {
          if (prev && prev !== s.undo.last && prev !== s.undo.batch) history.delete([sid, id, prev]);
        }
        for (const u of [opts.undo, opts.batchUndo])
          if (u) {
            if (u.before.doc_id !== id || u.before.session_id !== sid) throw new Error("REVISION_CONFLICT");
            history.put({ ...u, before: encodeSnapshot(u.before) }, [sid, id, u.id]);
          }
        if (opts.job) {
          const j = opts.job;
          if (j.doc_id !== id || j.session_id !== sid) throw new Error("REVISION_CONFLICT");
          tx.objectStore("jobs_v2").put(jobData(j), [sid, j.request_id]);
        }
        if (opts.batch) {
          const b = opts.batch;
          if (b.doc_id !== id || b.session_id !== sid) throw new Error("REVISION_CONFLICT");
          tx.objectStore("batches_v2").put(b, [sid, b.batch_id, id]);
        }
        tx.objectStore("results_v2").put(s, [sid, id]);
      });
    },
    async remove(sid: string, id: string, expected: number | null) {
      return write(sid, id, expected, (tx, old) => {
        for (const u of [old?.undo.last, old?.undo.batch])
          if (u) tx.objectStore("undo_v2").delete([sid, id, u]);
        tx.objectStore("results_v2").put(
          { session_id: sid, doc_id: id, deleted: true, result_revision: (expected ?? 0) + 1 },
          [sid, id],
        );
        for (const name of ["jobs_v2", "batches_v2"]) {
          const cursor = tx.objectStore(name).openCursor();
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (!c) return;
            if (c.value.session_id === sid && c.value.doc_id === id) c.delete();
            c.continue();
          };
        }
      });
    },
  };
}
export type ResultStore = Awaited<ReturnType<typeof openResultStore>>;
