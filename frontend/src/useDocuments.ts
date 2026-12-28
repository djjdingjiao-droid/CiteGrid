import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, deleteDocument, extractDocument, uploadDocument } from "./api";
import type { DirectRun } from "./directExtraction";
import { IS_DEMO_MODE } from "./config";
import { supportsDirect } from "./incremental";
import { hasResult, isProtected, isV2 } from "./resultReducer";
import {
  cloneFieldValue,
  emptyFieldResult,
  initExtractedFields,
  isFieldNeedsReview,
  parseFieldInput,
  valuesEqual,
} from "./fieldUtils";
import { hasErrorText } from "./i18n";
import type { Block, DocState, FieldResult, FieldType, LLMConfig, SchemaField, Warning } from "./types";

/** 上传并发上限（PRD §4.5-6）。 */
export const UPLOAD_CONCURRENCY = 4;

/** 批量提取并发上限（PRD §4.5-6）。 */
export const EXTRACT_CONCURRENCY = 3;

export type ExtractMode = "full" | "incremental";

export interface ExtractProgress {
  active: boolean;
  done: number;
  total: number;
  ok: number;
  fail: number;
  mode?: ExtractMode;
}

export interface IncrementalExtractTaskInput {
  docId: string;
  fields: SchemaField[];
  rawFields?: SchemaField[];
}

export interface IncrementalExtractOptions {
  skipEdited?: boolean;
}

export interface FailedIncrementalTask {
  docId: string;
  filename: string;
  fields: SchemaField[];
  rawFields: SchemaField[];
  errorCode: string;
}

export interface FailedIncrementalBatch {
  okCount: number;
  tasks: FailedIncrementalTask[];
  skipEdited: boolean;
}

export interface ExtractFinishSummary {
  ok: number;
  fail: number;
  total: number;
  cancelled: boolean;
  single: boolean;
  mode?: ExtractMode;
  failedTasks?: FailedIncrementalTask[];
  skipEdited?: boolean;
}

export interface ExtractFieldsResult {
  ok: boolean;
  count: number;
  errorCode?: string;
}

let localSeq = 0;
let incrementalTaskSeq = 0;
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

interface FullExtractTask {
  baseline: DocState;
  kind: "full";
  docId: string;
  schema: SchemaField[];
  rawSchema: SchemaField[];
  llmConfig: LLMConfig;
}

interface IncrementalExtractTask {
  baseline: DocState;
  kind: "incremental";
  taskId: string;
  docId: string;
  schema: SchemaField[];
  rawSchema: SchemaField[];
  llmConfig: LLMConfig;
  skipEdited: boolean;
}

type ExtractTask = FullExtractTask | IncrementalExtractTask;

interface BatchTracker {
  total: number;
  done: number;
  ok: number;
  fail: number;
  cancelled: boolean;
  single: boolean;
  mode: ExtractMode;
  failedTasks: FailedIncrementalTask[];
  skipEdited: boolean;
}

export interface UseDocumentsOptions {
  directRun?: { current: DirectRun | undefined };
  detectTemplate?: (blocks: Block[], filename: string) => string | null;
  onDocAutoClassified?: (
    docId: string,
    filename: string,
    templateId: string,
    batchSize: number,
    isActive: boolean,
  ) => void;
}

export function useDocuments(
  onExtractFinished?: (summary: ExtractFinishSummary) => void,
  options?: UseDocumentsOptions,
) {
  const [docs, renderDocs] = useState<DocState[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [extractProgress, setExtractProgress] = useState<ExtractProgress>({
    active: false,
    done: 0,
    total: 0,
    ok: 0,
    fail: 0,
  });
  const [extractingFields, setExtractingFields] = useState<Record<string, string[]>>({});
  const [failedIncremental, setFailedIncremental] = useState<FailedIncrementalBatch | null>(null);

  const docsRef = useRef<DocState[]>([]);
  // Async responses must see a blur/edit that happened earlier in the same event loop turn.
  const setDocs = useCallback((update: React.SetStateAction<DocState[]>) => {
    const next = typeof update === "function" ? update(docsRef.current) : update;
    docsRef.current = next;
    renderDocs(next);
  }, []);
  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;
  const finishCbRef = useRef(onExtractFinished);
  finishCbRef.current = onExtractFinished;
  const directRun = options?.directRun;
  const legacyCompatible = (d: DocState) => supportsDirect(d, !!directRun?.current);
  const detectTemplateRef = useRef(options?.detectTemplate);
  detectTemplateRef.current = options?.detectTemplate;
  const autoClassifiedCbRef = useRef(options?.onDocAutoClassified);
  autoClassifiedCbRef.current = options?.onDocAutoClassified;
  const uploadBatchSizeRef = useRef<Map<string, number>>(new Map());

  // 上传队列状态
  const files = useRef(new Map<string, File>());
  const uploadCtrls = useRef(new Map<string, AbortController>());
  const uploadPending = useRef<string[]>([]);
  const uploadRunning = useRef(0);

  // 提取队列状态（全量与批量增量共享并发上限 3 + AbortController）
  const extractCtrls = useRef(new Map<string, AbortController>());
  const incrementalCtrls = useRef(
    new Map<string, { docId: string; ctrl: AbortController; keys: string[] }>(),
  );
  const incrementalFieldOwner = useRef(new Map<string, string>());
  const incrementalAborted = useRef(new Set<string>());
  const extractPending = useRef<ExtractTask[]>([]);
  const extractRunning = useRef(0);
  const trackerRef = useRef<BatchTracker | null>(null);

  // 单字段补提状态（按 docId:fieldKey 记录独立 AbortController，不锁整篇）
  const fieldExtractCtrls = useRef(new Map<string, AbortController>());

  const addExtractingFieldKeys = useCallback((docId: string, keys: string[]) => {
    if (keys.length === 0) return;
    setExtractingFields((prev) => {
      const cur = new Set(prev[docId] ?? []);
      for (const k of keys) cur.add(k);
      return { ...prev, [docId]: Array.from(cur) };
    });
  }, []);

  const removeExtractingFieldKeys = useCallback((docId: string, keys: string[]) => {
    if (keys.length === 0) return;
    setExtractingFields((prev) => {
      const existing = prev[docId];
      if (!existing) return prev;
      const releaseSet = new Set(keys);
      const nextKeys = existing.filter((k) => !releaseSet.has(k));
      if (nextKeys.length === 0) {
        const next = { ...prev };
        delete next[docId];
        return next;
      }
      return { ...prev, [docId]: nextKeys };
    });
  }, []);

  const releaseIncrementalKeys = useCallback(
    (docId: string, keys: string[], taskId: string) => {
      const released: string[] = [];
      for (const k of keys) {
        const mapKey = `${docId}:${k}`;
        if (incrementalFieldOwner.current.get(mapKey) === taskId) {
          incrementalFieldOwner.current.delete(mapKey);
          released.push(k);
        }
      }
      removeExtractingFieldKeys(docId, released);
    },
    [removeExtractingFieldKeys],
  );

  const pruneFailedIncrementalDoc = useCallback((docIds: Set<string>) => {
    setFailedIncremental((prev) => {
      if (!prev) return prev;
      const remaining = prev.tasks.filter((item) => !docIds.has(item.docId));
      if (remaining.length === prev.tasks.length) return prev;
      return remaining.length > 0 ? { ...prev, tasks: remaining } : null;
    });
  }, []);

  const clearDocFieldExtracts = useCallback(
    (docId: string) => {
      const prefix = `${docId}:`;
      fieldExtractCtrls.current.forEach((ctrl, mapKey) => {
        if (mapKey.startsWith(prefix)) {
          ctrl.abort();
          fieldExtractCtrls.current.delete(mapKey);
        }
      });

      // 互斥清理：中止并移除该文档待执行/在途的批量增量任务，避免与整篇重抽、切模板或删除冲突
      let removedCount = 0;
      const keptPending: ExtractTask[] = [];
      for (const task of extractPending.current) {
        if (task.kind === "incremental" && task.docId === docId) {
          removedCount += 1;
          for (const f of task.schema) {
            const mapKey = `${docId}:${f.key}`;
            if (incrementalFieldOwner.current.get(mapKey) === task.taskId) {
              incrementalFieldOwner.current.delete(mapKey);
            }
          }
        } else {
          keptPending.push(task);
        }
      }
      extractPending.current = keptPending;

      incrementalCtrls.current.forEach((entry, taskId) => {
        if (entry.docId === docId) {
          removedCount += 1;
          incrementalAborted.current.add(taskId);
          entry.ctrl.abort();
          incrementalCtrls.current.delete(taskId);
          for (const k of entry.keys) {
            const mapKey = `${docId}:${k}`;
            if (incrementalFieldOwner.current.get(mapKey) === taskId) {
              incrementalFieldOwner.current.delete(mapKey);
            }
          }
        }
      });

      if (removedCount > 0 && trackerRef.current) {
        trackerRef.current.total = Math.max(trackerRef.current.done, trackerRef.current.total - removedCount);
        if (extractRunning.current === 0 && extractPending.current.length === 0) {
          trackerRef.current = null;
          setExtractProgress({ active: false, done: 0, total: 0, ok: 0, fail: 0 });
        } else {
          setExtractProgress({
            active: true,
            done: trackerRef.current.done,
            total: trackerRef.current.total,
            ok: trackerRef.current.ok,
            fail: trackerRef.current.fail,
            mode: trackerRef.current.mode,
          });
        }
      }

      setExtractingFields((prev) => {
        if (!(docId in prev)) return prev;
        const next = { ...prev };
        delete next[docId];
        return next;
      });
      pruneFailedIncrementalDoc(new Set([docId]));
    },
    [pruneFailedIncrementalDoc],
  );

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
          const batchSize = uploadBatchSizeRef.current.get(localId) ?? 1;
          uploadBatchSizeRef.current.delete(localId);
          const detectedTplId = detectTemplateRef.current?.(res.blocks, res.filename) ?? null;
          setDocs((prev) =>
            prev.map((d) =>
              d.doc_id === localId
                ? {
                    ...d,
                    doc_id: res.doc_id,
                    filename: res.filename,
                    template_id: detectedTplId ?? d.template_id,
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
          const isActiveDoc = activeIdRef.current === localId || activeIdRef.current === res.doc_id;
          setActiveId((cur) => (cur === localId ? res.doc_id : cur));
          if (detectedTplId) {
            autoClassifiedCbRef.current?.(res.doc_id, res.filename, detectedTplId, batchSize, isActiveDoc);
          }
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
    if (tr && !tr.cancelled && tr.total > 0) {
      if (tr.mode === "incremental" && tr.failedTasks.length > 0) {
        setFailedIncremental({
          okCount: tr.ok,
          tasks: tr.failedTasks,
          skipEdited: tr.skipEdited,
        });
      }
      finishCbRef.current?.({
        ok: tr.ok,
        fail: tr.fail,
        total: tr.total,
        cancelled: false,
        single: tr.single,
        mode: tr.mode,
        failedTasks: tr.failedTasks.length > 0 ? tr.failedTasks : undefined,
        skipEdited: tr.skipEdited,
      });
    }
  }, []);

  const pumpExtract = useCallback(() => {
    while (extractRunning.current < EXTRACT_CONCURRENCY && extractPending.current.length > 0) {
      const task = extractPending.current.shift()!;
      const current = docsRef.current.find((d) => d.doc_id === task.docId);
      const start = task.baseline;
      const target =
        current &&
        (!isV2(current) || start.template_id === current.template_id) &&
        current.base_revision === start.base_revision &&
        current.binding?.template_revision === start.binding?.template_revision
          ? current
          : undefined;

      if (task.kind === "full") {
        if (!target || !legacyCompatible(target) || target.pages.length === 0 || isLocalId(target.doc_id)) {
          if (current?.status === "extracting")
            patch(task.docId, (d) => ({ ...d, status: hasResult(d) ? "extracted" : "parsed" }));
          if (trackerRef.current) {
            trackerRef.current.done += 1;
            trackerRef.current.fail += 1;
            setExtractProgress({
              active: true,
              done: trackerRef.current.done,
              total: trackerRef.current.total,
              ok: trackerRef.current.ok,
              fail: trackerRef.current.fail,
              mode: trackerRef.current.mode,
            });
          }
          continue;
        }

        extractRunning.current += 1;
        const ctrl = new AbortController();
        const tracker = trackerRef.current;
        extractCtrls.current.set(task.docId, ctrl);

        (isV2(target) && directRun?.current
          ? directRun.current(target, task.llmConfig, ctrl.signal)
          : extractDocument(task.docId, task.schema, task.llmConfig, ctrl.signal)
        )
          .then((res) => {
            if (ctrl.signal.aborted || !docsRef.current.some((d) => d.doc_id === task.docId)) return;
            if (res) {
              const initialized = initExtractedFields(res.fields, task.rawSchema);
              patch(task.docId, (d) => {
                if (isV2(d)) return d;
                const fields = { ...d.fields };
                for (const [key, c] of Object.entries(initialized)) {
                  if (!isProtected(fields[key]) && fields[key] === target.fields[key]) fields[key] = c;
                }
                return {
                  ...d,
                  status: "extracted",
                  error: undefined,
                  fields,
                  warnings: mergeExtractWarnings(d.warnings, res.warnings),
                  verified: false,
                };
              });
            }
            if (tracker && trackerRef.current === tracker) {
              tracker.done += 1;
              tracker.ok += 1;
              setExtractProgress({
                active: true,
                done: tracker.done,
                total: tracker.total,
                ok: tracker.ok,
                fail: tracker.fail,
                mode: tracker.mode,
              });
            }
          })
          .catch((e: unknown) => {
            if (!docsRef.current.some((d) => d.doc_id === task.docId)) return;
            if (e instanceof ApiError && e.code === "ABORTED") {
              if (extractCtrls.current.get(task.docId) === ctrl) {
                patch(task.docId, (d) =>
                  d.status === "extracting"
                    ? { ...d, status: hasResult(d) ? "extracted" : "parsed", error: undefined }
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
                mode: tracker.mode,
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
        continue;
      }

      // 增量抽取任务：执行期间保持 doc.status 不变，仅驱动目标字段局部加载态
      const allTaskKeys = task.schema.map((f) => f.key);
      if (
        !target ||
        target.pages.length === 0 ||
        !legacyCompatible(target) ||
        isLocalId(target.doc_id) ||
        target.status === "parsing" ||
        target.status === "extracting"
      ) {
        releaseIncrementalKeys(task.docId, allTaskKeys, task.taskId);
        if (trackerRef.current) {
          trackerRef.current.done += 1;
          trackerRef.current.fail += 1;
          setExtractProgress({
            active: true,
            done: trackerRef.current.done,
            total: trackerRef.current.total,
            ok: trackerRef.current.ok,
            fail: trackerRef.current.fail,
            mode: trackerRef.current.mode,
          });
        }
        continue;
      }

      // 排队期间二次检查：若用户在排队等待时已手工编辑了部分字段，直接跳过不浪费请求
      const effectiveSchema = task.schema.filter(
        (f) =>
          (!task.skipEdited || !isProtected(target.fields[f.key])) &&
          target.fields[f.key]?.cell_revision === start.fields[f.key]?.cell_revision &&
          (isV2(target) || start.fields[f.key] === target.fields[f.key]),
      );
      const effectiveKeySet = new Set(effectiveSchema.map((f) => f.key));
      const skippedKeys = allTaskKeys.filter((k) => !effectiveKeySet.has(k));
      if (skippedKeys.length > 0) {
        releaseIncrementalKeys(task.docId, skippedKeys, task.taskId);
      }

      if (effectiveSchema.length === 0) {
        if (trackerRef.current) {
          trackerRef.current.done += 1;
          trackerRef.current.ok += 1;
          setExtractProgress({
            active: true,
            done: trackerRef.current.done,
            total: trackerRef.current.total,
            ok: trackerRef.current.ok,
            fail: trackerRef.current.fail,
            mode: trackerRef.current.mode,
          });
        }
        continue;
      }

      const effectiveKeys = effectiveSchema.map((f) => f.key);
      const effectiveRawSchema = task.rawSchema.filter((f) => effectiveKeySet.has(f.key));

      extractRunning.current += 1;
      const ctrl = new AbortController();
      const tracker = trackerRef.current;
      incrementalCtrls.current.set(task.taskId, {
        docId: task.docId,
        ctrl,
        keys: effectiveKeys,
      });

      (isV2(target) && directRun?.current
        ? directRun.current(target, task.llmConfig, ctrl.signal, effectiveKeys, !task.skipEdited)
        : extractDocument(task.docId, effectiveSchema, task.llmConfig, ctrl.signal)
      )
        .then((res) => {
          if (
            ctrl.signal.aborted ||
            incrementalAborted.current.has(task.taskId) ||
            !docsRef.current.some((d) => d.doc_id === task.docId)
          ) {
            return;
          }
          if (res) {
            const incoming = initExtractedFields(res.fields, effectiveRawSchema);
            patch(task.docId, (d) => {
              if (isV2(d)) return d;
              const nextFields: Record<string, FieldResult> = { ...d.fields };
              const newlyMerged: FieldResult[] = [];
              for (const key of effectiveKeys) {
                if (!(key in incoming)) continue;
                // 在途竞态保护：请求期间用户手工改过该单元格时绝不覆盖
                if (d.fields[key] !== target.fields[key] || (task.skipEdited && isProtected(d.fields[key])))
                  continue;
                nextFields[key] = incoming[key];
                newlyMerged.push(incoming[key]);
              }
              const hasNewReview = newlyMerged.some((f) => isFieldNeedsReview(f));
              const nextVerified = d.verified && !hasNewReview;
              const nextStatus = d.status === "parsed" || d.status === "error" ? "extracted" : d.status;
              return {
                ...d,
                status: nextStatus,
                error: nextStatus === "extracted" ? undefined : d.error,
                fields: nextFields,
                warnings: mergeExtractWarnings(d.warnings, res.warnings),
                verified: nextVerified,
              };
            });
          }
          if (tracker && trackerRef.current === tracker) {
            tracker.done += 1;
            tracker.ok += 1;
            setExtractProgress({
              active: true,
              done: tracker.done,
              total: tracker.total,
              ok: tracker.ok,
              fail: tracker.fail,
              mode: tracker.mode,
            });
          }
        })
        .catch((e: unknown) => {
          if (ctrl.signal.aborted || incrementalAborted.current.has(task.taskId)) return;
          if (e instanceof ApiError && e.code === "ABORTED") return;
          const curDoc = docsRef.current.find((d) => d.doc_id === task.docId);
          if (!curDoc) return;
          // 单份失败隔离：严禁改写 doc.status 或破坏已有字段
          if (tracker && trackerRef.current === tracker) {
            tracker.done += 1;
            tracker.fail += 1;
            tracker.failedTasks.push({
              docId: task.docId,
              filename: curDoc.filename,
              fields: effectiveSchema,
              rawFields: effectiveRawSchema,
              errorCode: errorToField(e),
            });
            setExtractProgress({
              active: true,
              done: tracker.done,
              total: tracker.total,
              ok: tracker.ok,
              fail: tracker.fail,
              mode: tracker.mode,
            });
          }
        })
        .finally(() => {
          incrementalAborted.current.delete(task.taskId);
          if (incrementalCtrls.current.get(task.taskId)?.ctrl === ctrl) {
            incrementalCtrls.current.delete(task.taskId);
          }
          releaseIncrementalKeys(task.docId, effectiveKeys, task.taskId);
          extractRunning.current -= 1;
          pumpExtract();
          finishBatchIfIdle();
        });
    }
    finishBatchIfIdle();
  }, [patch, finishBatchIfIdle, releaseIncrementalKeys]);

  const enqueueUpload = useCallback(
    (localId: string, file: File) => {
      files.current.set(localId, file);
      uploadPending.current.push(localId);
      pumpUpload();
    },
    [pumpUpload],
  );

  const enqueueExtract = useCallback(
    (
      docIds: string[],
      schemaOrResolver: SchemaField[] | ((doc: DocState) => SchemaField[]),
      llmConfig: LLMConfig,
      templateIdOrResolver?: string | ((doc: DocState) => string | undefined),
      rawSchemaOrResolver?: SchemaField[] | ((doc: DocState) => SchemaField[]),
    ): number => {
      const resolveSchema =
        typeof schemaOrResolver === "function" ? schemaOrResolver : () => schemaOrResolver;
      const resolveRawSchema =
        typeof rawSchemaOrResolver === "function"
          ? rawSchemaOrResolver
          : rawSchemaOrResolver
            ? () => rawSchemaOrResolver
            : resolveSchema;
      const resolveTemplateId =
        typeof templateIdOrResolver === "function" ? templateIdOrResolver : () => templateIdOrResolver;

      const eligible: Array<{
        doc: DocState;
        schema: SchemaField[];
        rawSchema: SchemaField[];
        templateId?: string;
      }> = [];
      for (const id of docIds) {
        const d = docsRef.current.find((item) => item.doc_id === id);
        if (
          !d ||
          !legacyCompatible(d) ||
          d.pages.length === 0 ||
          isLocalId(d.doc_id) ||
          d.status === "parsing" ||
          d.status === "extracting"
        ) {
          continue;
        }
        const schema = resolveSchema(d);
        if (schema.length === 0) continue;
        eligible.push({
          doc: d,
          schema,
          rawSchema: resolveRawSchema(d),
          templateId: resolveTemplateId(d),
        });
      }
      if (eligible.length === 0) return 0;

      const eligibleMap = new Map(eligible.map((item) => [item.doc.doc_id, item]));
      eligible.forEach((item) => clearDocFieldExtracts(item.doc.doc_id));
      setDocs((prev) =>
        prev.map((d) => {
          const item = eligibleMap.get(d.doc_id);
          if (!item) return d;
          return {
            ...d,
            status: "extracting",
            error: undefined,
            template_id: item.templateId ?? d.template_id,
          };
        }),
      );

      if (!trackerRef.current || (trackerRef.current.total === 0 && trackerRef.current.done === 0)) {
        trackerRef.current = {
          total: eligible.length,
          done: 0,
          ok: 0,
          fail: 0,
          cancelled: false,
          single: eligible.length === 1,
          mode: "full",
          failedTasks: [],
          skipEdited: false,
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
        mode: trackerRef.current.mode,
      });

      for (const item of eligible) {
        extractPending.current.push({
          kind: "full",
          baseline: item.doc,
          docId: item.doc.doc_id,
          schema: item.schema,
          rawSchema: item.rawSchema,
          llmConfig,
        });
      }
      pumpExtract();
      return eligible.length;
    },
    [clearDocFieldExtracts, pumpExtract],
  );

  /**
   * 跨文档批量增量抽取（并发上限 3，共享进度条与取消）：
   * - 执行期间保持 doc.status 不变，仅用 extractingFields 驱动目标单元格/卡片局部旋转；
   * - 默认跳过人工修改（edited: true）的单元格（入队前过滤 + 排队/在途二次竞态保护）；
   * - 无新预警时保留 verified: true；单份失败不破坏已有字段并收集供一键重试。
   */
  const enqueueIncrementalExtract = useCallback(
    (
      tasks: IncrementalExtractTaskInput[],
      llmConfig: LLMConfig,
      options?: IncrementalExtractOptions,
    ): number => {
      const skipEdited = options?.skipEdited ?? true;
      const eligible: IncrementalExtractTask[] = [];

      for (const item of tasks) {
        const doc = docsRef.current.find((d) => d.doc_id === item.docId);
        if (
          !doc ||
          !legacyCompatible(doc) ||
          doc.pages.length === 0 ||
          isLocalId(doc.doc_id) ||
          doc.status === "parsing" ||
          doc.status === "extracting"
        ) {
          continue;
        }
        const rawByKey = new Map((item.rawFields ?? item.fields).map((f) => [f.key, f]));
        const seen = new Set<string>();
        const fieldsToRun: SchemaField[] = [];
        for (const f of item.fields) {
          if (seen.has(f.key)) continue;
          seen.add(f.key);
          const lockKey = `${doc.doc_id}:${f.key}`;
          if (fieldExtractCtrls.current.has(lockKey) || incrementalFieldOwner.current.has(lockKey)) {
            continue;
          }
          if (skipEdited && isProtected(doc.fields[f.key])) {
            continue;
          }
          fieldsToRun.push(f);
        }
        if (fieldsToRun.length === 0) continue;

        const taskId = `inc_${++incrementalTaskSeq}`;
        const rawFieldsToRun = fieldsToRun.map((f) => rawByKey.get(f.key) ?? f);
        eligible.push({
          kind: "incremental",
          baseline: doc,
          taskId,
          docId: doc.doc_id,
          schema: fieldsToRun,
          rawSchema: rawFieldsToRun,
          llmConfig,
          skipEdited,
        });
      }

      if (eligible.length === 0) return 0;

      setFailedIncremental(null);

      for (const task of eligible) {
        const keys = task.schema.map((f) => f.key);
        for (const k of keys) {
          incrementalFieldOwner.current.set(`${task.docId}:${k}`, task.taskId);
        }
        addExtractingFieldKeys(task.docId, keys);
      }

      if (!trackerRef.current || (trackerRef.current.total === 0 && trackerRef.current.done === 0)) {
        trackerRef.current = {
          total: eligible.length,
          done: 0,
          ok: 0,
          fail: 0,
          cancelled: false,
          single: eligible.length === 1,
          mode: "incremental",
          failedTasks: [],
          skipEdited,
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
        mode: trackerRef.current.mode,
      });

      for (const task of eligible) {
        extractPending.current.push(task);
      }
      pumpExtract();
      return eligible.length;
    },
    [addExtractingFieldKeys, pumpExtract],
  );

  const dismissFailedIncremental = useCallback(() => {
    setFailedIncremental(null);
  }, []);

  /** 单字段重提 / 增量补提新字段：仅传目标字段给 /api/extract，按 key 合并结果且不影响其他字段。 */
  const extractFields = useCallback(
    async (
      docId: string,
      targetSchema: SchemaField[],
      llmConfig: LLMConfig,
      rawTargetSchema?: SchemaField[],
    ): Promise<ExtractFieldsResult | null> => {
      const target = docsRef.current.find((d) => d.doc_id === docId);
      if (!target || !legacyCompatible(target) || target.pages.length === 0 || isLocalId(target.doc_id))
        return null;
      if (target.status === "parsing" || target.status === "extracting") return null;

      const fieldsToRun = targetSchema.filter((f) => {
        const lockKey = `${docId}:${f.key}`;
        return !fieldExtractCtrls.current.has(lockKey) && !incrementalFieldOwner.current.has(lockKey);
      });
      if (fieldsToRun.length === 0) return null;

      const rawByKey = new Map((rawTargetSchema ?? targetSchema).map((f) => [f.key, f]));
      const rawFieldsToRun = fieldsToRun.map((f) => rawByKey.get(f.key) ?? f);

      const keys = fieldsToRun.map((f) => f.key);
      const ctrl = new AbortController();
      for (const k of keys) {
        fieldExtractCtrls.current.set(`${docId}:${k}`, ctrl);
      }

      addExtractingFieldKeys(docId, keys);

      try {
        if (isV2(target) && directRun?.current) {
          await directRun.current(target, llmConfig, ctrl.signal, keys, false);
          return { ok: true, count: keys.length };
        }
        const res = await extractDocument(docId, fieldsToRun, llmConfig, ctrl.signal);
        if (ctrl.signal.aborted || !docsRef.current.some((d) => d.doc_id === docId)) {
          return null;
        }
        const mergedIncoming = initExtractedFields(res.fields, rawFieldsToRun);
        const hasNewReview = Object.values(mergedIncoming).some((f) => isFieldNeedsReview(f));
        patch(docId, (d) =>
          isV2(d)
            ? d
            : {
                ...d,
                status: "extracted",
                error: undefined,
                fields: {
                  ...d.fields,
                  ...Object.fromEntries(
                    Object.entries(mergedIncoming).filter(([k]) => d.fields[k] === target.fields[k]),
                  ),
                },
                warnings: mergeExtractWarnings(d.warnings, res.warnings),
                verified: d.verified && !hasNewReview,
              },
        );
        return { ok: true, count: keys.length };
      } catch (e: unknown) {
        if (ctrl.signal.aborted || !docsRef.current.some((d) => d.doc_id === docId)) {
          return null;
        }
        if (e instanceof ApiError && e.code === "ABORTED") return null;
        return { ok: false, count: 0, errorCode: errorToField(e) };
      } finally {
        const releasedKeys: string[] = [];
        for (const k of keys) {
          const mapKey = `${docId}:${k}`;
          if (fieldExtractCtrls.current.get(mapKey) === ctrl) {
            fieldExtractCtrls.current.delete(mapKey);
            releasedKeys.push(k);
          }
        }
        removeExtractingFieldKeys(docId, releasedKeys);
      }
    },
    [addExtractingFieldKeys, patch, removeExtractingFieldKeys],
  );

  const cancelExtract = useCallback(() => {
    const queuedFullIds = new Set<string>();
    const releaseByDoc = new Map<string, string[]>();

    for (const task of extractPending.current) {
      if (task.kind === "full") {
        queuedFullIds.add(task.docId);
      } else {
        const list = releaseByDoc.get(task.docId) ?? [];
        for (const f of task.schema) {
          const mapKey = `${task.docId}:${f.key}`;
          if (incrementalFieldOwner.current.get(mapKey) === task.taskId) {
            incrementalFieldOwner.current.delete(mapKey);
            list.push(f.key);
          }
        }
        releaseByDoc.set(task.docId, list);
      }
    }
    extractPending.current = [];

    const prevMode = trackerRef.current?.mode;
    const prevOk = trackerRef.current?.ok ?? 0;
    const prevFail = trackerRef.current?.fail ?? 0;
    const prevTotal = trackerRef.current?.total ?? 0;
    if (trackerRef.current) {
      trackerRef.current.cancelled = true;
    }

    extractCtrls.current.forEach((ctrl, id) => {
      queuedFullIds.add(id);
      ctrl.abort();
    });

    incrementalCtrls.current.forEach((entry, taskId) => {
      incrementalAborted.current.add(taskId);
      entry.ctrl.abort();
      const list = releaseByDoc.get(entry.docId) ?? [];
      for (const k of entry.keys) {
        const mapKey = `${entry.docId}:${k}`;
        if (incrementalFieldOwner.current.get(mapKey) === taskId) {
          incrementalFieldOwner.current.delete(mapKey);
          list.push(k);
        }
      }
      releaseByDoc.set(entry.docId, list);
    });
    incrementalCtrls.current.clear();

    if (releaseByDoc.size > 0) {
      setExtractingFields((prev) => {
        let changed = false;
        const next = { ...prev };
        releaseByDoc.forEach((keys, docId) => {
          const existing = next[docId];
          if (!existing || keys.length === 0) return;
          const releaseSet = new Set(keys);
          const filtered = existing.filter((k) => !releaseSet.has(k));
          if (filtered.length !== existing.length) {
            changed = true;
            if (filtered.length === 0) delete next[docId];
            else next[docId] = filtered;
          }
        });
        return changed ? next : prev;
      });
    }

    if (queuedFullIds.size > 0) {
      setDocs((prev) =>
        prev.map((d) =>
          queuedFullIds.has(d.doc_id) && d.status === "extracting"
            ? { ...d, status: hasResult(d) ? "extracted" : "parsed", error: undefined }
            : d,
        ),
      );
    }
    trackerRef.current = null;
    setExtractProgress({ active: false, done: 0, total: 0, ok: 0, fail: 0 });
    finishCbRef.current?.({
      ok: prevOk,
      fail: prevFail,
      total: prevTotal,
      cancelled: true,
      single: false,
      mode: prevMode,
    });
  }, []);

  const addFiles = useCallback(
    (list: FileList | File[], defaultTemplateId?: string) => {
      const incoming = Array.from(list);
      if (incoming.length === 0) return;
      const created: DocState[] = [];
      const accepted: { id: string; file: File }[] = [];
      for (const file of incoming) {
        const id = `local_${++localSeq}`;
        const base: DocState = {
          doc_id: id,
          filename: file.name,
          template_id: defaultTemplateId || undefined,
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
      accepted.forEach(({ id, file }) => {
        uploadBatchSizeRef.current.set(id, accepted.length);
        enqueueUpload(id, file);
      });
    },
    [enqueueUpload],
  );

  const setDocTemplate = useCallback(
    (docId: string, nextTemplateId: string): boolean => {
      let hadFields = false;
      const target = docsRef.current.find((d) => d.doc_id === docId);
      if (!target || target.template_id === nextTemplateId) return false;
      if (isV2(target)) return false;
      hadFields = hasResult(target);
      clearDocFieldExtracts(docId);
      if (target.status === "extracting") {
        extractCtrls.current.get(docId)?.abort();
        extractPending.current = extractPending.current.filter((t) => t.docId !== docId);
      }
      patch(docId, (d) => {
        return {
          ...d,
          template_id: nextTemplateId,
          fields: {},
          verified: false,
          error: d.status === "error" && d.pages.length === 0 ? d.error : undefined,
          status: d.pages.length > 0 ? "parsed" : d.status,
          warnings: d.warnings.filter((w) => w.code === "NO_TEXT_LAYER"),
        };
      });
      return hadFields;
    },
    [clearDocFieldExtracts, patch],
  );

  /** 删除自定义模板时，将引用该模板的所有会话文档安全回退至 fallbackTemplateId（保留 PDF 解析结果）。 */
  const reassignDocsTemplate = useCallback(
    (removedTemplateId: string, fallbackTemplateId: string): number => {
      const affected = docsRef.current.filter((d) => !isV2(d) && d.template_id === removedTemplateId);
      if (affected.length === 0) return 0;

      const affectedIds = new Set(affected.map((d) => d.doc_id));
      for (const id of affectedIds) {
        clearDocFieldExtracts(id);
        if (extractCtrls.current.has(id)) {
          extractCtrls.current.get(id)?.abort();
        }
      }
      extractPending.current = extractPending.current.filter((t) => !affectedIds.has(t.docId));

      setDocs((prev) =>
        prev.map((d) => {
          if (isV2(d) || d.template_id !== removedTemplateId) return d;
          return {
            ...d,
            template_id: fallbackTemplateId,
            fields: {},
            verified: false,
            error: d.status === "error" && d.pages.length === 0 ? d.error : undefined,
            status: d.pages.length > 0 ? "parsed" : d.status,
            warnings: d.warnings.filter((w) => w.code === "NO_TEXT_LAYER"),
          };
        }),
      );
      return affected.length;
    },
    [clearDocFieldExtracts],
  );

  const retry = useCallback(
    (
      id: string,
      schema?: SchemaField[],
      llmConfig?: LLMConfig,
      templateId?: string,
      rawSchema?: SchemaField[],
    ) => {
      const doc = docsRef.current.find((d) => d.doc_id === id);
      if (!doc) return;
      // 已解析完成的文档说明失败发生在提取阶段 -> 直接重试提取
      if (doc.pages.length > 0 && !isLocalId(id) && schema && llmConfig) {
        enqueueExtract([id], schema, llmConfig, templateId, rawSchema);
        return;
      }
      const file = files.current.get(id);
      if (!file) return;
      patch(id, (d) => ({ ...d, status: "parsing", error: undefined }));
      enqueueUpload(id, file);
    },
    [enqueueExtract, enqueueUpload, patch],
  );

  const removeDoc = useCallback(
    (id: string, deleted = false) => {
      uploadCtrls.current.get(id)?.abort();
      extractCtrls.current.get(id)?.abort();
      clearDocFieldExtracts(id);
      files.current.delete(id);
      uploadBatchSizeRef.current.delete(id);
      uploadPending.current = uploadPending.current.filter((p) => p !== id);
      extractPending.current = extractPending.current.filter((t) => t.docId !== id);
      const idx = docsRef.current.findIndex((d) => d.doc_id === id);
      const neighbor = docsRef.current[idx + 1] ?? docsRef.current[idx - 1];
      setDocs((prev) => prev.filter((d) => d.doc_id !== id));
      setActiveId((cur) => (cur === id ? (neighbor?.doc_id ?? null) : cur));
      if (!deleted && !IS_DEMO_MODE && !isLocalId(id)) void deleteDocument(id).catch(() => undefined);
    },
    [clearDocFieldExtracts],
  );

  /** 直接替换当前文档队列（用于离线 Demo 切换模板时载入示例数据）。 */
  const replaceDocs = useCallback((nextDocs: DocState[], nextActiveId?: string | null) => {
    setDocs(nextDocs);
    setActiveId(nextActiveId !== undefined ? nextActiveId : (nextDocs[0]?.doc_id ?? null));
  }, []);

  /** 更新单字段值并自动维护 edited / not_found 留痕。 */
  const updateFieldValue = useCallback(
    (docId: string, fieldKey: string, rawText: string, type: FieldType) => {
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
    },
    [patch],
  );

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
    const iCtrls = incrementalCtrls.current;
    const fCtrls = fieldExtractCtrls.current;
    return () => {
      uCtrls.forEach((c) => c.abort());
      eCtrls.forEach((c) => c.abort());
      iCtrls.forEach((entry) => entry.ctrl.abort());
      fCtrls.forEach((c) => c.abort());
    };
  }, []);

  return {
    docs,
    docsRef,
    setDocs,
    patch,
    activeId,
    setActiveId,
    extractProgress,
    extractingFields,
    failedIncremental,
    addFiles,
    retry,
    removeDoc,
    enqueueExtract,
    enqueueIncrementalExtract,
    dismissFailedIncremental,
    extractFields,
    cancelExtract,
    updateFieldValue,
    confirmField,
    restoreField,
    setVerified,
    setDocTemplate,
    reassignDocsTemplate,
    replaceDocs,
  };
}
