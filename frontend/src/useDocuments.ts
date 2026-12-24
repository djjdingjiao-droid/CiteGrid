import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, deleteDocument, extractDocument, uploadDocument } from "./api";
import { IS_DEMO_MODE } from "./config";
import {
  cloneFieldValue,
  emptyFieldResult,
  initExtractedFields,
  parseFieldInput,
  valuesEqual,
} from "./fieldUtils";
import { hasErrorText } from "./i18n";
import type { DocState, FieldResult, FieldType, LLMConfig, SchemaField, Warning } from "./types";

/** 上传并发上限（PRD §4.5-6）。 */
export const UPLOAD_CONCURRENCY = 4;

/** 批量提取并发上限（PRD §4.5-6）。 */
export const EXTRACT_CONCURRENCY = 3;

export interface ExtractProgress {
  active: boolean;
  done: number;
  total: number;
  ok: number;
  fail: number;
}

export interface ExtractFinishSummary {
  ok: number;
  fail: number;
  total: number;
  cancelled: boolean;
  single: boolean;
}

let localSeq = 0;
const isLocalId = (id: string) => id.startsWith("local_");

function looksLikePdf(file: File): boolean {
  return file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf";
}

/** error 字段存标准化 code（可本地化）；未知 code 则存后端 message 以便回退展示。 */
function errorToField(e: unknown): string {
  if (e instanceof ApiError) return hasErrorText(e.code) ? e.code : e.message || e.code;
  return "UNKNOWN";
}

/** 保留解析期警告（如 NO_TEXT_LAYER），并替换为本次提取警告（如 DOC_TRUNCATED）。 */
function mergeExtractWarnings(existing: Warning[], incoming: Warning[]): Warning[] {
  const parseWarnings = existing.filter((w) => w.code === "NO_TEXT_LAYER");
  const seen = new Set(parseWarnings.map((w) => `${w.code}:${(w.pages ?? []).join(",")}`));
  const merged = [...parseWarnings];
  for (const w of incoming) {
    const key = `${w.code}:${(w.pages ?? []).join(",")}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(w);
    }
  }
  return merged;
}

interface ExtractTask {
  docId: string;
  schema: SchemaField[];
  llmConfig: LLMConfig;
}

interface BatchTracker {
  total: number;
  done: number;
  ok: number;
  fail: number;
  cancelled: boolean;
  single: boolean;
}

export function useDocuments(onExtractFinished?: (summary: ExtractFinishSummary) => void) {
  const [docs, setDocs] = useState<DocState[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [extractProgress, setExtractProgress] = useState<ExtractProgress>({
    active: false,
    done: 0,
    total: 0,
    ok: 0,
    fail: 0,
  });

  const docsRef = useRef<DocState[]>([]);
  docsRef.current = docs;
  const finishCbRef = useRef(onExtractFinished);
  finishCbRef.current = onExtractFinished;

  // 上传队列状态
  const files = useRef(new Map<string, File>());
  const uploadCtrls = useRef(new Map<string, AbortController>());
  const uploadPending = useRef<string[]>([]);
  const uploadRunning = useRef(0);

  // 提取队列状态（并发上限 3 + AbortController）
  const extractCtrls = useRef(new Map<string, AbortController>());
  const extractPending = useRef<ExtractTask[]>([]);
  const extractRunning = useRef(0);
  const trackerRef = useRef<BatchTracker | null>(null);

  const patch = useCallback((id: string, update: (d: DocState) => DocState) => {
    setDocs((prev) => prev.map((d) => (d.doc_id === id ? update(d) : d)));
  }, []);

  const pumpUpload = useCallback(() => {
    while (uploadRunning.current < UPLOAD_CONCURRENCY && uploadPending.current.length > 0) {
      const localId = uploadPending.current.shift()!;
      const file = files.current.get(localId);
      if (!file) continue;
      uploadRunning.current += 1;
      const ctrl = new AbortController();
      uploadCtrls.current.set(localId, ctrl);

      uploadDocument(file, ctrl.signal)
        .then((res) => {
          if (!files.current.has(localId)) {
            void deleteDocument(res.doc_id).catch(() => undefined);
            return;
          }
          files.current.delete(localId);
          setDocs((prev) =>
            prev.map((d) =>
              d.doc_id === localId
                ? {
                    ...d,
                    doc_id: res.doc_id,
                    filename: res.filename,
                    page_count: res.page_count,
                    pages: res.pages,
                    blocks: res.blocks,
                    warnings: res.warnings,
                    status: "parsed",
                    error: undefined,
                  }
                : d,
            ),
          );
          setActiveId((cur) => (cur === localId ? res.doc_id : cur));
        })
        .catch((e: unknown) => {
          if (!files.current.has(localId)) return;
          if (e instanceof ApiError && e.code === "ABORTED") return;
          patch(localId, (d) => ({ ...d, status: "error", error: errorToField(e) }));
        })
        .finally(() => {
          uploadCtrls.current.delete(localId);
          uploadRunning.current -= 1;
          pumpUpload();
        });
    }
  }, [patch]);

  const finishBatchIfIdle = useCallback(() => {
    if (extractRunning.current > 0 || extractPending.current.length > 0) return;
    const tr = trackerRef.current;
    trackerRef.current = null;
    setExtractProgress({ active: false, done: 0, total: 0, ok: 0, fail: 0 });
    if (tr && !tr.cancelled) {
      finishCbRef.current?.({ ok: tr.ok, fail: tr.fail, total: tr.total, cancelled: false, single: tr.single });
    }
  }, []);

  const pumpExtract = useCallback(() => {
    while (extractRunning.current < EXTRACT_CONCURRENCY && extractPending.current.length > 0) {
      const task = extractPending.current.shift()!;
      const target = docsRef.current.find((d) => d.doc_id === task.docId);
      if (!target || target.pages.length === 0 || isLocalId(target.doc_id)) {
        if (trackerRef.current) {
          trackerRef.current.done += 1;
          trackerRef.current.fail += 1;
        }
        continue;
      }

      extractRunning.current += 1;
      const ctrl = new AbortController();
      const tracker = trackerRef.current;
      extractCtrls.current.set(task.docId, ctrl);

      extractDocument(task.docId, task.schema, task.llmConfig, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted || !docsRef.current.some((d) => d.doc_id === task.docId)) return;
          const initialized = initExtractedFields(res.fields);
          patch(task.docId, (d) => ({
            ...d,
            status: "extracted",
            error: undefined,
            fields: initialized,
            warnings: mergeExtractWarnings(d.warnings, res.warnings),
            verified: false,
          }));
          if (tracker && trackerRef.current === tracker) {
            tracker.done += 1;
            tracker.ok += 1;
            setExtractProgress({
              active: true,
              done: tracker.done,
              total: tracker.total,
              ok: tracker.ok,
              fail: tracker.fail,
            });
          }
        })
        .catch((e: unknown) => {
          if (!docsRef.current.some((d) => d.doc_id === task.docId)) return;
          if (e instanceof ApiError && e.code === "ABORTED") {
            if (extractCtrls.current.get(task.docId) === ctrl) {
              patch(task.docId, (d) =>
                d.status === "extracting"
                  ? { ...d, status: Object.keys(d.fields).length > 0 ? "extracted" : "parsed", error: undefined }
                  : d,
              );
            }
            return;
          }
          if (extractCtrls.current.get(task.docId) === ctrl) {
            patch(task.docId, (d) => ({ ...d, status: "error", error: errorToField(e) }));
          }
          if (tracker && trackerRef.current === tracker) {
            tracker.done += 1;
            tracker.fail += 1;
            setExtractProgress({
              active: true,
              done: tracker.done,
              total: tracker.total,
              ok: tracker.ok,
              fail: tracker.fail,
            });
          }
        })
        .finally(() => {
          if (extractCtrls.current.get(task.docId) === ctrl) {
            extractCtrls.current.delete(task.docId);
          }
          extractRunning.current -= 1;
          pumpExtract();
          finishBatchIfIdle();
        });
    }
  }, [patch, finishBatchIfIdle]);

  const enqueueUpload = useCallback(
    (localId: string, file: File) => {
      files.current.set(localId, file);
      uploadPending.current.push(localId);
      pumpUpload();
    },
    [pumpUpload],
  );

  const enqueueExtract = useCallback(
    (docIds: string[], schema: SchemaField[], llmConfig: LLMConfig): number => {
      if (schema.length === 0) return 0;
      const eligible = docIds.filter((id) => {
        const d = docsRef.current.find((item) => item.doc_id === id);
        return d && d.pages.length > 0 && !isLocalId(d.doc_id) && d.status !== "parsing" && d.status !== "extracting";
      });
      if (eligible.length === 0) return 0;

      const eligibleSet = new Set(eligible);
      setDocs((prev) =>
        prev.map((d) => (eligibleSet.has(d.doc_id) ? { ...d, status: "extracting", error: undefined } : d)),
      );

      if (!trackerRef.current) {
        trackerRef.current = {
          total: eligible.length,
          done: 0,
          ok: 0,
          fail: 0,
          cancelled: false,
          single: eligible.length === 1,
        };
      } else {
        trackerRef.current.total += eligible.length;
        trackerRef.current.single = false;
      }

      setExtractProgress({
        active: true,
        done: trackerRef.current.done,
        total: trackerRef.current.total,
        ok: trackerRef.current.ok,
        fail: trackerRef.current.fail,
      });

      for (const docId of eligible) {
        extractPending.current.push({ docId, schema, llmConfig });
      }
      pumpExtract();
      return eligible.length;
    },
    [pumpExtract],
  );

  const cancelExtract = useCallback(() => {
    const queuedIds = new Set(extractPending.current.map((t) => t.docId));
    extractPending.current = [];
    if (trackerRef.current) {
      trackerRef.current.cancelled = true;
    }
    extractCtrls.current.forEach((ctrl, id) => {
      queuedIds.add(id);
      ctrl.abort();
    });
    if (queuedIds.size > 0) {
      setDocs((prev) =>
        prev.map((d) =>
          queuedIds.has(d.doc_id) && d.status === "extracting"
            ? { ...d, status: Object.keys(d.fields).length > 0 ? "extracted" : "parsed", error: undefined }
            : d,
        ),
      );
    }
    trackerRef.current = null;
    setExtractProgress({ active: false, done: 0, total: 0, ok: 0, fail: 0 });
    finishCbRef.current?.({ ok: 0, fail: 0, total: 0, cancelled: true, single: false });
  }, []);

  const addFiles = useCallback(
    (list: FileList | File[]) => {
      const incoming = Array.from(list);
      if (incoming.length === 0) return;
      const created: DocState[] = [];
      const accepted: { id: string; file: File }[] = [];
      for (const file of incoming) {
        const id = `local_${++localSeq}`;
        const base: DocState = {
          doc_id: id,
          filename: file.name,
          page_count: 0,
          pages: [],
          blocks: [],
          warnings: [],
          status: "parsing",
          fields: {},
          verified: false,
        };
        if (!looksLikePdf(file)) {
          created.push({ ...base, status: "error", error: "UNSUPPORTED_FILE" });
        } else {
          created.push(base);
          accepted.push({ id, file });
        }
      }
      setDocs((prev) => [...prev, ...created]);
      setActiveId((cur) => cur ?? created[0].doc_id);
      accepted.forEach(({ id, file }) => enqueueUpload(id, file));
    },
    [enqueueUpload],
  );

  const retry = useCallback(
    (id: string, schema?: SchemaField[], llmConfig?: LLMConfig) => {
      const doc = docsRef.current.find((d) => d.doc_id === id);
      if (!doc) return;
      // 已解析完成的文档说明失败发生在提取阶段 -> 直接重试提取
      if (doc.pages.length > 0 && !isLocalId(id) && schema && llmConfig) {
        enqueueExtract([id], schema, llmConfig);
        return;
      }
      const file = files.current.get(id);
      if (!file) return;
      patch(id, (d) => ({ ...d, status: "parsing", error: undefined }));
      enqueueUpload(id, file);
    },
    [enqueueExtract, enqueueUpload, patch],
  );

  const removeDoc = useCallback((id: string) => {
    uploadCtrls.current.get(id)?.abort();
    extractCtrls.current.get(id)?.abort();
    files.current.delete(id);
    uploadPending.current = uploadPending.current.filter((p) => p !== id);
    extractPending.current = extractPending.current.filter((t) => t.docId !== id);
    setDocs((prev) => {
      const idx = prev.findIndex((d) => d.doc_id === id);
      const next = prev.filter((d) => d.doc_id !== id);
      setActiveId((cur) => (cur === id ? (next[Math.min(idx, next.length - 1)]?.doc_id ?? null) : cur));
      return next;
    });
    if (!IS_DEMO_MODE && !isLocalId(id)) void deleteDocument(id).catch(() => undefined);
  }, []);

  /** 直接替换当前文档队列（用于离线 Demo 切换模板时载入示例数据）。 */
  const replaceDocs = useCallback((nextDocs: DocState[], nextActiveId?: string | null) => {
    setDocs(nextDocs);
    setActiveId(nextActiveId !== undefined ? nextActiveId : (nextDocs[0]?.doc_id ?? null));
  }, []);

  /** 更新单字段值并自动维护 edited / not_found 留痕。 */
  const updateFieldValue = useCallback((docId: string, fieldKey: string, rawText: string, type: FieldType) => {
    const parsedVal = parseFieldInput(rawText, type);
    patch(docId, (d) => {
      const prevField: FieldResult = d.fields[fieldKey] ?? emptyFieldResult();
      const orig = prevField.original_value;
      const edited = !valuesEqual(parsedVal, orig);
      const isEmpty = parsedVal === null || (Array.isArray(parsedVal) && parsedVal.length === 0);
      return {
        ...d,
        fields: {
          ...d.fields,
          [fieldKey]: {
            ...prevField,
            value: parsedVal,
            edited,
            not_found: isEmpty,
          },
        },
      };
    });
  }, [patch]);

  /** 人工确认单字段：置 needs_review = false 并消除 warning。 */
  const confirmField = useCallback(
    (docId: string, fieldKey: string) => {
      patch(docId, (d) => {
        const f = d.fields[fieldKey];
        if (!f) return d;
        return {
          ...d,
          fields: {
            ...d.fields,
            [fieldKey]: {
              ...f,
              needs_review: false,
              warning: null,
            },
          },
        };
      });
    },
    [patch],
  );

  /** 还原 AI 原始提取值。 */
  const restoreField = useCallback(
    (docId: string, fieldKey: string) => {
      patch(docId, (d) => {
        const f = d.fields[fieldKey];
        if (!f) return d;
        const restored = cloneFieldValue(f.original_value);
        const isEmpty = restored === null || (Array.isArray(restored) && restored.length === 0);
        return {
          ...d,
          fields: {
            ...d.fields,
            [fieldKey]: {
              ...f,
              value: restored,
              edited: false,
              not_found: isEmpty,
            },
          },
        };
      });
    },
    [patch],
  );

  const toggleVerified = useCallback(
    (docId: string): boolean => {
      let nextVal = false;
      setDocs((prev) =>
        prev.map((d) => {
          if (d.doc_id !== docId) return d;
          nextVal = !d.verified;
          return { ...d, verified: nextVal };
        }),
      );
      return nextVal;
    },
    [],
  );

  const setVerified = useCallback(
    (docId: string, verified: boolean) => {
      patch(docId, (d) => ({ ...d, verified }));
    },
    [patch],
  );

  // 卸载时中断所有在途请求
  useEffect(() => {
    const uCtrls = uploadCtrls.current;
    const eCtrls = extractCtrls.current;
    return () => {
      uCtrls.forEach((c) => c.abort());
      eCtrls.forEach((c) => c.abort());
    };
  }, []);

  return {
    docs,
    activeId,
    setActiveId,
    extractProgress,
    addFiles,
    retry,
    removeDoc,
    enqueueExtract,
    cancelExtract,
    updateFieldValue,
    confirmField,
    restoreField,
    toggleVerified,
    setVerified,
    replaceDocs,
  };
}
