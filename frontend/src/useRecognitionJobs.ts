import { useCallback, useEffect, useRef, useState } from "react";
import type { RangeRequest, RemoteCall } from "./remoteOCR";
import { ApiError } from "./api";
import { recognitionPointers } from "./requestRecovery";
import {
  cancelJob,
  lookupRequest,
  operationMessage,
  pollJob,
  postV2,
  readDocument,
  type Job,
  type Pointer,
} from "./clientV2";
import { refreshSource, type LayerChange, type RecognitionMode } from "./documentV2";
import { attachResult, encodeSnapshot, hasResult, isV2, makeResult, uid } from "./resultReducer";
import { templateDefinition } from "./templateV2";
import { rememberJob, type Session, type Workspace } from "./useDocumentImport";
import type { BBox, Block, TemplatePreset, Warning } from "./types";
import type { ResultDoc } from "./typesV2";

export type RegionReading = {
  region_id: string;
  page: number;
  bbox: BBox;
  blocks: Block[];
  affected_block_ids: string[];
  warnings: Warning[];
};
export type ReadingResult = { doc_id: string; base_revision: number; regions: RegionReading[] };
type Work = {
  type: "running" | "staged" | "applying";
  job_id?: string;
  progress?: Job["progress"];
  job?: Job<ReadingResult>;
  result_revision: number;
};
type Options = {
  w: Workspace;
  session: Session;
  zh: boolean;
  notify: (s: string) => void;
  accepted?: (d: ResultDoc, oldRevision: number, page: number, box: BBox) => void;
  classify: (d: ResultDoc) => TemplatePreset | undefined;
  selected: (d: ResultDoc, t: TemplatePreset) => void;
};
const route = (id: string) => "/documents/" + encodeURIComponent(id) + "/recognitions";

export function useRecognitionJobs(options: Options) {
  const current = useRef(options);
  current.current = options;
  const { w, session } = options;
  const enabled = !!session.caps?.features.recognition;
  const providers = session.caps?.ocr_backends ?? [];
  const external = enabled && providers.includes("http_v1");
  const [remote, setRemote] = useState<{ target?: RangeRequest } | null>(null);
  const showRemote = (d?: ResultDoc, pages: number[] = [], rotation = 0, bbox?: BBox) => {
    if (!external) return;
    const target = d
      ? {
          doc_id: d.doc_id,
          base_revision: d.base_revision,
          rotation,
          targets: pages.map((page) => ({ page, bbox })),
        }
      : undefined;
    setRemote({ target });
  };
  const watchers = useRef(new Map<string, AbortController>());
  const [tasks, setTasks] = useState<Record<string, Work>>({});
  const taskRef = useRef<Record<string, Work>>({});
  const stopped = useRef(new Set<string>());
  const classified = useRef(new Set<string>());
  const setTask = useCallback((id: string, data?: Work) => {
    const all = { ...taskRef.current };
    if (data) all[id] = data;
    else delete all[id];
    taskRef.current = all;
    setTasks(all);
  }, []);
  const message = useCallback(
    (e: unknown) => current.current.notify(operationMessage(e, current.current.zh)),
    [],
  );

  const reload = useCallback(async (id: string, signal?: AbortSignal, receipt?: LayerChange) => {
    const wire = await readDocument(id, signal);
    if (signal?.aborted) return;
    current.current.w.patch(id, (d) => {
      if (!isV2(d) || d.base_revision > wire.revision) return d;
      return { ...refreshSource(d, wire, receipt), progress: undefined, uploadError: undefined };
    });
  }, []);

  useEffect(() => {
    const all = watchers.current;
    return () => {
      all.forEach((c) => c.abort());
      all.clear();
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const { classify, selected, w } = current.current;
    for (const d of w.docs) {
      if (!isV2(d) || !d.kind) continue;
      const id = d.doc_id;
      const jid = d.active_job_id;
      if (!jid && d.sourceStatus === "ready" && !classified.current.has(id)) {
        classified.current.add(id);
        if (
          !d.binding.template_id &&
          !hasResult(d) &&
          d.kind === "pdf" &&
          d.pages.some((p) => p.source === "native")
        ) {
          const t = classify(d);
          if (t) {
            const next = makeResult({
              ...encodeSnapshot(d),
              template_snapshot: templateDefinition(t),
              binding: { template_id: t.id, template_revision: t.template_revision ?? 1, origin: "auto" },
              result_revision: d.result_revision + 1,
            });
            w.patch(id, (old) =>
              isV2(old) && old.result_revision === d.result_revision ? attachResult(old, next) : old,
            );
            if (id === w.activeId) selected(d, t);
          }
        }
      }
      if (!jid || watchers.current.has(jid) || d.uploadError) continue;
      const ctrl = new AbortController();
      watchers.current.set(jid, ctrl);
      let done = -1;
      void pollJob(jid, ctrl.signal, async (j) => {
        if (j.status === "running" || j.status === "queued") {
          if (j.progress.done > 0 && j.progress.done !== done) await reload(id, ctrl.signal);
          done = j.progress.done;
          w.patch(id, (s) => ({ ...s, progress: j.progress }));
        }
      })
        .then(async (state) => {
          await reload(id, ctrl.signal);
          if (d.request_id && !ctrl.signal.aborted && w.docsRef.current.some((s) => s.doc_id === id))
            await rememberJob(session, {
              operation: "import",
              request_id: d.request_id,
              session_id: d.session_id,
              doc_id: id,
              status: state.status,
              job_id: jid,
              queue_order: d.queue_order,
              batch_id: d.import_batch_id,
            }).catch(() => {});
        })
        .catch((e) => {
          if (!ctrl.signal.aborted)
            w.patch(id, (s) => ({ ...s, uploadError: operationMessage(e, current.current.zh) }));
        })
        .finally(() => watchers.current.delete(jid));
    }
  }, [enabled, w.docs, reload, session, w.activeId]);

  // Restore only after hydration. Never reconstruct or resubmit external settings.
  useEffect(() => {
    const sid = session.sessionId;
    const store = session.db.current;
    if (!enabled || !sid || !store) return;
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    void store
      .jobs(sid)
      .then(async (records) => {
        const docs = current.current.w.docsRef.current.filter(isV2);
        const pending = await recognitionPointers(docs, records, (id) => lookupRequest(id, signal));
        await Promise.all(
          pending.map(async (record) => {
            const { doc_id: id, job_id: jid } = record;
            const active = () => taskRef.current[id];
            if (signal.aborted || active() || stopped.current.has(id) || watchers.current.has(jid)) return;
            const work: Work = { type: "running", job_id: jid, result_revision: record.result_revision! };
            setTask(id, work);
            try {
              const job = await pollJob<ReadingResult>(jid, signal, (j) => {
                if (!signal.aborted && taskRef.current[id]?.job_id === jid)
                  setTask(id, { ...work, progress: j.progress });
              });
              if (signal.aborted || taskRef.current[id]?.job_id !== jid || stopped.current.has(id)) return;
              if (
                job.operation === "recognize" &&
                job.doc_id === id &&
                job.candidate === "staged" &&
                job.result?.regions.length &&
                job.result.doc_id === id &&
                job.result.base_revision === record.base_revision
              ) {
                setTask(id, { ...work, type: "staged", job });
              }
            } catch (e) {
              if (!signal.aborted) message(e);
            } finally {
              if (taskRef.current[id]?.job_id === jid && taskRef.current[id].type === "running") setTask(id);
            }
          }),
        );
      })
      .catch((e) => {
        if (!signal.aborted) message(e);
      });
    return () => ctrl.abort();
  }, [enabled, session.sessionId, session.db, message, setTask]);

  const start = useCallback(
    async (
      d: ResultDoc,
      pages: number[],
      mode: Exclude<RecognitionMode, "preview"> = "auto",
      rotation = 0,
      bbox?: BBox,
      external?: RemoteCall,
    ) => {
      const id = d.doc_id;
      if (!pages.length || taskRef.current[id] || d.active_job_id) return;
      const opts = current.current;
      if (
        !external &&
        pages.length > 1 &&
        !window.confirm(
          opts.zh
            ? "将重新识别 " +
                pages.length +
                " 页。已有 " +
                (d.rows.length + Object.values(d.fields).filter((c) => c.state !== "pending").length) +
                " 条记录或字段，确认候选前保留原结果。"
            : "Read " +
                pages.length +
                " pages again? Current results stay in place until you accept the preview.",
        )
      )
        return;
      const key = external?.request_id ?? uid("read");
      const record = {
        operation: "recognize",
        created: Date.now(),
        request_id: key,
        session_id: d.session_id,
        doc_id: id,
        result_revision: d.result_revision,
        base_revision: d.base_revision,
        template_revision: d.binding.template_revision,
        method: external?.provider ?? "local",
        provider_config_revision: external?.remote.config_revision,
      };
      const work: Work = { type: "running", result_revision: d.result_revision };
      stopped.current.delete(id);
      setTask(id, work);
      try {
        await rememberJob(opts.session, { ...record, status: "pending" });
        if (stopped.current.has(id)) {
          await rememberJob(opts.session, { ...record, status: "cancelled" });
          return;
        }
        const live = opts.w.docsRef.current.find((d) => d.doc_id === id);
        if (
          !isV2(live) ||
          live.base_revision !== record.base_revision ||
          live.result_revision !== record.result_revision
        )
          throw new Error("REVISION_CONFLICT");
        const pointer = await postV2<Pointer>(route(id), {
          request_id: key,
          base_revision: d.base_revision,
          targets: pages.map((page) => ({ page, bbox })),
          mode,
          rotation,
          provider: "local",
          ...external,
        });
        work.job_id = pointer.job_id;
        await rememberJob(opts.session, { ...record, status: pointer.status, job_id: pointer.job_id }).catch(
          () => {},
        );
        if (stopped.current.has(id)) {
          await cancelJob(pointer.job_id);
          await rememberJob(opts.session, { ...record, status: "cancelled", job_id: pointer.job_id });
          return;
        }
        setTask(id, { ...work });
        const ctrl = new AbortController();
        watchers.current.set(pointer.job_id, ctrl);
        const job = await pollJob<ReadingResult>(pointer.job_id, ctrl.signal, (j) => {
          if (!stopped.current.has(id)) setTask(id, { ...work, progress: j.progress });
        });
        await rememberJob(opts.session, {
          ...record,
          status: stopped.current.has(id) ? "cancelled" : job.status,
          job_id: pointer.job_id,
        });
        if (stopped.current.has(id)) return;
        if (job.status === "cancelled") return;
        if (!job.result?.regions.length || job.candidate !== "staged")
          throw new ApiError(job.error?.code ?? "OCR_NO_TEXT", job.error?.message ?? "");
        setTask(id, { ...work, type: "staged", job });
      } catch (e) {
        const unknown = e instanceof ApiError && ["NETWORK_ERROR", "REQUEST_UNKNOWN"].includes(e.code);
        if (!stopped.current.has(id)) {
          await rememberJob(opts.session, {
            ...record,
            job_id: work.job_id,
            status: unknown ? "unknown" : "failed",
          }).catch(() => {});
          message(e);
        }
      } finally {
        if (work.job_id) watchers.current.delete(work.job_id);
        if ((taskRef.current[id] as Work | undefined)?.type === "running") setTask(id);
      }
    },
    [message, setTask],
  );

  const cancel = useCallback(
    async (d: ResultDoc) => {
      const id = d.doc_id;
      const task = taskRef.current[id];
      if (task?.type === "applying") return;
      const jid = task?.job_id ?? d.active_job_id;
      stopped.current.add(id);
      try {
        if (jid) await cancelJob(jid);
        if (task?.type === "staged") setTask(id);
        if (d.active_job_id && d.uploadError) await reload(id);
      } catch (e) {
        message(e);
      }
    },
    [setTask, message, reload],
  );

  const submit = useCallback(
    async (d: ResultDoc, undo = false, regionIds?: string[]) => {
      const id = d.doc_id;
      const work = taskRef.current[id];
      if (undo ? !d.sourceUndoId || work : work?.type !== "staged") return;
      if (
        !undo &&
        (work?.job?.result?.base_revision !== d.base_revision || work?.result_revision !== d.result_revision)
      ) {
        message(new Error("REVISION_CONFLICT"));
        return;
      }
      const opts = current.current;
      const key = uid(undo ? "restore" : "accept");
      const record = {
        operation: undo ? "undo" : "apply",
        request_id: key,
        session_id: d.session_id,
        doc_id: id,
        result_revision: d.result_revision,
        base_revision: d.base_revision,
        job_id: work?.job_id,
      };
      setTask(id, { type: "applying", result_revision: d.result_revision });
      try {
        await rememberJob(opts.session, { ...record, status: "pending" });
        const active = opts.w.docsRef.current.find((s) => s.doc_id === id);
        if (
          !isV2(active) ||
          active.base_revision !== record.base_revision ||
          active.result_revision !== record.result_revision
        )
          throw new Error("REVISION_CONFLICT");
        const receipt = await postV2<LayerChange>(
          route(id) + (undo ? "/undo" : "/" + work?.job_id + "/apply"),
          {
            request_id: key,
            base_revision: d.base_revision,
            ...(undo
              ? { undo_id: d.sourceUndoId }
              : { region_ids: regionIds ?? work?.job?.result?.regions.map((r) => r.region_id) }),
          },
        );
        await reload(id, undefined, receipt);
        const live = opts.w.docsRef.current.find((d) => d.doc_id === id);
        const regions = work?.job?.result?.regions;
        if (!undo && isV2(live) && regions?.length === 1) {
          opts.accepted?.(live, record.result_revision, regions[0].page, regions[0].bbox);
        }
        await rememberJob(opts.session, { ...record, status: "applied" });
        opts.notify(
          undo
            ? opts.zh
              ? "已恢复上版文字"
              : "Previous text restored"
            : opts.zh
              ? "已更新文字，校对值已保留。"
              : "Text updated. Reviewed values were kept.",
        );
      } catch (e) {
        message(e);
      } finally {
        setTask(id);
      }
    },
    [message, reload, setTask],
  );

  const forget = useCallback(
    (d: ResultDoc) => {
      stopped.current.add(d.doc_id);
      if (d.active_job_id) watchers.current.get(d.active_job_id)?.abort();
      const work = taskRef.current[d.doc_id];
      if (work?.job_id) watchers.current.get(work.job_id)?.abort();
      setTask(d.doc_id);
    },
    [setTask],
  );
  return {
    enabled,
    tasks,
    start,
    cancel,
    submit,
    forget,
    reload,
    external,
    showRemote,
    remote,
    closeRemote: () => setRemote(null),
    providers,
  };
}
export type RecognitionJobs = ReturnType<typeof useRecognitionJobs>;
