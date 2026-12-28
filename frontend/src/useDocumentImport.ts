import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, uploadItem } from "./api";
import {
  cancelJob,
  deleteV2,
  lookupRequest,
  operationMessage,
  pollJob,
  postV2,
  readDocument,
  type Pointer,
} from "./clientV2";
import {
  allowImagePaste,
  clipboardImages,
  importPlan,
  imported,
  mergePlan,
  type ImportItem,
  type RecognitionMode,
} from "./documentV2";
import { uid } from "./resultReducer";
import type { DocState, TemplatePreset } from "./types";
import type { useDocuments } from "./useDocuments";
import type { useResultSession } from "./useResultSession";
import type { JobRecord } from "./resultStore";

export type Workspace = Pick<
  ReturnType<typeof useDocuments>,
  "docs" | "docsRef" | "patch" | "setDocs" | "activeId" | "setActiveId"
>;
export type Session = ReturnType<typeof useResultSession>;
type Options = {
  w: Workspace;
  session: Session;
  zh: boolean;
  notify: (s: string) => void;
  selectTemplate: (id: string) => void;
};

export async function rememberJob(session: Session, record: JobRecord) {
  try {
    if (!session.db.current) throw new Error("SAVE_FAILED");
    await session.db.current.recordJob(record);
  } catch {
    session.setProblem("SAVE_FAILED");
    throw new Error("SAVE_FAILED");
  }
}

export function useDocumentImport(options: Options) {
  const { w, session, zh } = options;
  const enabled = !!session.caps?.features.image_import;
  const current = useRef(options);
  current.current = options;
  const items = useRef(new Map<string, ImportItem>());
  const pending = useRef<ImportItem[]>([]);
  const active = useRef(new Map<string, AbortController>());
  const alive = useRef(true);
  const seq = useRef(0);
  const [mode, setMode] = useState<RecognitionMode>("auto");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [merging, setMerging] = useState(false);
  const mergeJob = useRef<{ id?: string; cancelled: boolean } | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeOrder, setMergeOrder] = useState<string[]>([]);
  const [mergeName, setMergeName] = useState("");
  const [mergeError, setMergeError] = useState("");

  useEffect(() => {
    alive.current = true;
    const running = active.current;
    return () => {
      alive.current = false;
      running.forEach((c) => c.abort());
    };
  }, []);

  function order(count: number) {
    const max = current.current.w.docsRef.current.reduce((n, d) => Math.max(n, (d.queue_order ?? -1) + 1), 0);
    const start = Math.max(seq.current, max);
    seq.current = start + count;
    return start;
  }

  const pump = useCallback(function dispatch() {
    while (alive.current && active.current.size < 4 && pending.current.length) {
      const item = pending.current.shift()!;
      const id = item.localId;
      if (!items.current.has(id)) continue;
      const ctrl = new AbortController();
      active.current.set(id, ctrl);
      const { w, session } = current.current;
      const record: JobRecord = {
        operation: "import",
        doc_id: id,
        request_id: item.request_id,
        session_id: session.sessionId,
        status: "pending",
        batch_id: item.import_batch_id,
        import_index: item.import_index,
        queue_order: item.queue_order,
        filename: item.file.name,
      };
      void (async () => {
        const max = session.caps?.limits.max_upload_bytes;
        if (max && item.file.size > max) throw new ApiError("FILE_TOO_LARGE", "File too large");
        // An unavailable database must be visible, but must not prevent local preview.
        await rememberJob(session, record).catch(() => {});
        if (!items.current.has(id)) return;
        const accepted = await uploadItem(item, ctrl.signal).catch(async (e) => {
          if (!(e instanceof ApiError) || !["NETWORK_ERROR", "UPLOAD_BLOCKED"].includes(e.code)) throw e;
          const receipt = await lookupRequest(item.request_id, ctrl.signal).catch(() => null);
          if (receipt?.job_id) return receipt;
          throw e;
        });
        if (!alive.current) return;
        const wire = await readDocument(accepted.doc_id, ctrl.signal);
        if (!items.current.has(id)) {
          await deleteV2(wire.doc_id, wire.revision);
          return;
        }
        const template = item.explicit ? item.template : undefined;
        const d = imported(wire, session.sessionId, template, item.explicit);
        w.setDocs((all) => all.map((old) => (old.doc_id === id ? d : old)));
        w.setActiveId((cur) => (cur === id ? d.doc_id : cur));
        items.current.delete(id);
        await rememberJob(session, {
          ...record,
          ...accepted,
          status: wire.active_job_id ? "accepted" : "completed",
        }).catch(() => {});
      })()
        .catch((e) => {
          if (!alive.current || !items.current.has(id)) return;
          const code = e instanceof ApiError ? e.code : "UPLOAD_FAILED";
          const message = operationMessage(e, current.current.zh);
          w.patch(id, (d) => ({ ...d, status: "error", error: code, uploadError: message }));
          void rememberJob(session, { ...record, status: "failed" }).catch(() => {});
        })
        .finally(() => {
          active.current.delete(id);
          dispatch();
        });
    }
  }, []);

  const add = useCallback(
    (files: File[], template?: TemplatePreset, explicit = false) => {
      if (!files.length || !enabled) return;
      const { w } = current.current;
      const group = importPlan(files, order(files.length), mode, template, explicit);
      const docs = group.map(
        (i): DocState => ({
          doc_id: i.localId,
          filename: i.file.name,
          template_id: explicit ? template?.id : undefined,
          status: "parsing",
          fields: {},
          pages: [],
          page_count: 0,
          blocks: [],
          verified: false,
          warnings: [],
          import_batch_id: i.import_batch_id,
          request_id: i.request_id,
          import_index: i.import_index,
          queue_order: i.queue_order,
        }),
      );
      w.setDocs((old) => [...old, ...docs]);
      w.setActiveId(docs[0].doc_id);
      for (const i of group) {
        items.current.set(i.localId, i);
        pending.current.push(i);
      }
      pump();
    },
    [enabled, mode, pump],
  );

  const retry = useCallback(
    (id: string) => {
      const item = items.current.get(id);
      if (!item || active.current.has(id)) return;
      const next = { ...item, request_id: uid("upload"), mode };
      items.current.set(id, next);
      current.current.w.patch(id, (d) => ({
        ...d,
        status: "parsing",
        error: undefined,
        uploadError: undefined,
        request_id: next.request_id,
      }));
      pending.current.push(next);
      pump();
    },
    [mode, pump],
  );

  const forget = useCallback((id: string) => {
    items.current.delete(id);
    pending.current = pending.current.filter((i) => i.localId !== id);
    setChecked((prev) => {
      const set = new Set(prev);
      set.delete(id);
      return set;
    });
  }, []);

  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selected = w.docs.filter((d) => checked.has(d.doc_id));
  const canMerge =
    enabled && selected.length >= 2 && selected.every((d) => d.kind && d.kind !== "pdf" && !d.active_job_id);
  function openMerge() {
    if (!canMerge) return;
    setMergeOrder(selected.map((d) => d.doc_id));
    setMergeName(selected[0].filename.replace(/\.[^.]+$/, "") + (zh ? " · 合并" : " · Merged"));
    setMergeError("");
    setMergeOpen(true);
  }
  async function merge() {
    if (merging || !mergeName.trim()) return;
    setMerging(true);
    setMergeError("");
    const token: { id?: string; cancelled: boolean } = { cancelled: false };
    mergeJob.current = token;
    try {
      const plan = mergePlan(w.docsRef.current, mergeOrder, mergeName, order(1));
      const record = {
        operation: "merge",
        doc_id: plan.request_id,
        session_id: session.sessionId,
        request_id: plan.request_id,
        queue_order: plan.queue_order,
        batch_id: plan.import_batch_id,
        filename: plan.filename,
      };
      await rememberJob(session, { ...record, status: "pending" });
      if (token.cancelled) return;
      const pointer = await postV2<Pointer>("/documents/merge", plan);
      token.id = pointer.job_id;
      if (token.cancelled) await cancelJob(token.id);
      const job = await pollJob(token.id, new AbortController().signal);
      if (job.status === "cancelled") return;
      if (job.status !== "succeeded") throw new Error(job.error?.code);
      const wire = await readDocument(pointer.doc_id);
      if (token.cancelled) {
        await deleteV2(wire.doc_id, wire.revision);
        return;
      }
      const combined = imported(wire, session.sessionId);
      w.setDocs((all) => [...all, combined].sort((a, b) => (a.queue_order ?? 0) - (b.queue_order ?? 0)));
      w.setActiveId(wire.doc_id);
      setChecked(new Set([wire.doc_id]));
      setMergeOpen(false);
      await rememberJob(session, { ...record, ...pointer, status: "completed" });
    } catch (e) {
      setMergeError(operationMessage(e, zh));
    } finally {
      mergeJob.current = null;
      setMerging(false);
    }
  }
  function closeMerge() {
    const token = mergeJob.current;
    if (token) {
      token.cancelled = true;
      if (token.id)
        void cancelJob(token.id).catch(() =>
          options.notify(zh ? "请刷新检查合并状态。" : "Reload to check merge status."),
        );
    }
    setMergeOpen(false);
  }

  return {
    enabled,
    add,
    retry,
    forget,
    mode,
    setMode,
    checked,
    toggle,
    setChecked,
    selected,
    canMerge,
    openMerge,
    mergeOpen,
    mergeOrder,
    setMergeOrder,
    mergeName,
    setMergeName,
    merging,
    mergeError,
    merge,
    closeMerge,
  };
}

export function useImagePaste(
  enabled: boolean,
  onFiles: (files: File[]) => void,
  zh: boolean,
  notify: (s: string) => void,
) {
  const sequence = useRef(1);
  const handler = useRef(onFiles);
  handler.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    let composing = false;
    const start = () => {
      composing = true;
    };
    const end = () => {
      composing = false;
    };
    let queue = Promise.resolve();
    const paste = (e: ClipboardEvent) => {
      if (
        e.defaultPrevented ||
        !e.clipboardData ||
        !allowImagePaste(
          e.target,
          !!document.querySelector('dialog[open],[aria-modal="true"]:not([hidden])'),
          composing,
        )
      )
        return;
      const items = Array.from(e.clipboardData.items);
      const files = items
        .filter((i) => i.kind === "file" && i.type.startsWith("image/"))
        .map((i) => i.getAsFile())
        .filter((f): f is File => !!f);
      if (!files.length)
        files.push(...Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/")));
      if (!files.length) return;
      e.preventDefault();
      const first = sequence.current;
      sequence.current += files.length;
      queue = queue
        .then(async () => {
          const images = await clipboardImages(files, new Date(), first, zh);
          if (images.length) handler.current(images);
          else notify(zh ? "请将截图转换为 PNG 或 JPEG。" : "Convert the screenshot to PNG or JPEG.");
        })
        .catch(() => notify(zh ? "无法读取剪贴板图片。" : "Unable to read the clipboard image."));
    };
    window.addEventListener("compositionstart", start);
    window.addEventListener("compositionend", end);
    window.addEventListener("paste", paste);
    return () => {
      window.removeEventListener("compositionstart", start);
      window.removeEventListener("compositionend", end);
      window.removeEventListener("paste", paste);
    };
  }, [enabled, zh, notify]);
}
