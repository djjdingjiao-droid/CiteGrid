import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchDocument, fetchSessionDocuments, fetchTemplates } from "./api";
import { DataPane, type DataViewMode, type PendingSchemaSyncBanner } from "./components/DataPane";
import { ExportModal } from "./components/ExportModal";
import { LocalRunModal } from "./components/LocalRunModal";
import { ModelModal } from "./components/ModelModal";
import { PdfPane, type FocusRequest } from "./components/PdfPane";
import { SchemaModal } from "./components/SchemaModal";
import { Sidebar } from "./components/Sidebar";
import type { ColumnExtractMode } from "./components/SummaryGrid";
import { TopBar } from "./components/TopBar";
import { IS_DEMO_MODE } from "./config";
import type { DemoBundle } from "./data/demoData";
import {
  applySchemaFieldEdits,
  BUILTIN_TEMPLATE_IDS,
  clearSessionSnapshot,
  computeFieldFingerprint,
  detectTemplateId,
  diffRawSchemas,
  getActiveLlmConfig,
  hasActiveLlmConfig,
  inferProviderLabel,
  isFieldNeedsReview,
  isFieldStale,
  isProfileConfigured,
  loadActiveTemplateId,
  loadCustomSchemas,
  loadCustomTemplates,
  loadLlmProfilesStore,
  loadSessionSnapshot,
  type PersistedDocSnapshot,
  mergeWarnings,
  projectField,
  projectSchema,
  saveActiveTemplateId,
  saveCustomSchemas,
  saveCustomTemplates,
  saveLlmProfilesStore,
  saveSessionSnapshot,
} from "./fieldUtils";
import { useI18n } from "./i18n";
import type { DocState, FieldType, LLMConfig, LLMProfilesStore, LLMProviderId, SchemaField, TemplatePreset } from "./types";
import { useDocuments, type ExtractFinishSummary } from "./useDocuments";

function cloneDocs(docs: DocState[]): DocState[] {
  return structuredClone(docs);
}

const DEFAULT_SPLIT_RATIO = 48;
const MIN_SPLIT_RATIO = 28;
const MAX_SPLIT_RATIO = 68;
const clampSplit = (pct: number) => Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, pct));
const EMPTY_EXTRACTING_KEYS: string[] = [];

interface PendingTemplateSync {
  templateId: string;
  addedKeys: string[];
  changedKeys: string[];
  source?: "modal" | "inline";
  excludeDocId?: string;
  tunedFieldKey?: string;
}

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export default function App() {
  const { lang, t, err } = useI18n();
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [toastOpen, setToastOpen] = useState(false);
  const toastRef = useRef<HTMLDivElement>(null);
  const toastOpenRef = useRef(false);
  toastOpenRef.current = toastOpen;
  const toastTimerRef = useRef<number | null>(null);
  const toastHideTimerRef = useRef<number | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const ensureToastOnTop = useCallback((forceLift = false) => {
    const el = toastRef.current as (HTMLDivElement & {
      showPopover?: () => void;
      hidePopover?: () => void;
    }) | null;
    if (!el || typeof el.showPopover !== "function") return;
    try {
      const isPopoverOpen = el.matches(":popover-open");
      if (forceLift && isPopoverOpen && typeof el.hidePopover === "function") {
        el.hidePopover();
        el.showPopover();
      } else if (!isPopoverOpen) {
        el.showPopover();
      }
    } catch {
      // 不支持或状态切换异常时回退到普通定位与 z-index
    }
  }, []);

  const showToast = useCallback(
    (msg: string) => {
      if (toastHideTimerRef.current !== null) {
        window.clearTimeout(toastHideTimerRef.current);
        toastHideTimerRef.current = null;
      }
      setToastMsg(msg);
      setToastOpen(true);
      ensureToastOnTop(true);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = window.setTimeout(() => {
        setToastOpen(false);
        toastTimerRef.current = null;
        toastHideTimerRef.current = window.setTimeout(() => {
          const el = toastRef.current as (HTMLDivElement & {
            hidePopover?: () => void;
          }) | null;
          if (el && typeof el.hidePopover === "function") {
            try {
              if (el.matches(":popover-open")) el.hidePopover();
            } catch {
              // ignore
            }
          }
          setToastMsg(null);
          toastHideTimerRef.current = null;
        }, 220);
      }, 2600);
    },
    [ensureToastOnTop],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      if (toastHideTimerRef.current !== null) window.clearTimeout(toastHideTimerRef.current);
    };
  }, []);

  const handleExtractFinished = useCallback(
    (summary: ExtractFinishSummary) => {
      if (summary.mode === "incremental") {
        if (summary.cancelled) {
          showToast(tRef.current("toast.incrementalCancelled"));
        } else if (summary.fail > 0) {
          showToast(
            tRef.current("toast.incrementalDoneWithFail", {
              ok: summary.ok,
              fail: summary.fail,
            }),
          );
        } else if (summary.ok > 0) {
          showToast(tRef.current("toast.incrementalDone", { ok: summary.ok }));
        }
        return;
      }
      if (summary.cancelled) {
        showToast(tRef.current("toast.extractCancelled"));
      } else if (summary.single) {
        if (summary.ok > 0) showToast(tRef.current("toast.singleExtractDone"));
      } else {
        showToast(tRef.current("toast.extractDone", { ok: summary.ok, fail: summary.fail }));
      }
    },
    [showToast],
  );

  // 供 useDocuments 回调访问最新模板列表与筛选态（避免 Hook 声明顺序循环）
  const templatesRef = useRef<TemplatePreset[]>([]);
  const activeTemplateIdRef = useRef("");
  const sidebarFilterRef = useRef("all");
  const langRef = useRef(lang);
  langRef.current = lang;

  const [sidebarFilter, setSidebarFilter] = useState("all");
  sidebarFilterRef.current = sidebarFilter;

  const handleDetectTemplate = useCallback(
    (blocks: DocState["blocks"], filename: string): string | null =>
      detectTemplateId(blocks, filename, templatesRef.current),
    [],
  );

  const handleDocAutoClassified = useCallback(
    (_docId: string, filename: string, templateId: string, batchSize: number, isActive: boolean) => {
      const tpl = templatesRef.current.find((item) => item.id === templateId);
      if (!tpl) return;
      const tplLabel = langRef.current === "en" ? tpl.name_en : tpl.name;
      if (isActive && templateId !== activeTemplateIdRef.current) {
        setActiveTemplateId(templateId);
        setFilterWarningsOnly(false);
        if (sidebarFilterRef.current !== "all" && sidebarFilterRef.current !== templateId) {
          setSidebarFilter("all");
        }
        if (batchSize === 1) {
          showToast(tRef.current("toast.autoClassified", { name: filename, tpl: tplLabel }));
        }
      }
    },
    [showToast],
  );

  const {
    docs,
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
  } = useDocuments(handleExtractFinished, {
    detectTemplate: handleDetectTemplate,
    onDocAutoClassified: handleDocAutoClassified,
  });

  // 5 槽位模型配置档案（仅存浏览器 localStorage: citegrid_llm_profiles，自动兼容迁移 citegrid_llm_config）
  const [llmStore, setLlmStore] = useState<LLMProfilesStore>(() => loadLlmProfilesStore());
  const llmConfig = useMemo(() => getActiveLlmConfig(llmStore), [llmStore]);
  const llmConfigured = useMemo(() => hasActiveLlmConfig(llmStore), [llmStore]);

  // 4 个原生 <dialog> 弹窗状态
  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [localModalOpen, setLocalModalOpen] = useState(false);

  // 若弹窗打开时已有 Toast 显示，重新把 Toast 提升到 Top Layer 栈顶
  useEffect(() => {
    if (!toastOpenRef.current) return;
    if (schemaModalOpen || modelModalOpen || exportModalOpen || localModalOpen) {
      ensureToastOnTop(true);
    }
  }, [schemaModalOpen, modelModalOpen, exportModalOpen, localModalOpen, ensureToastOnTop]);

  // 模板加载与中英双语投影（PRD §4.5-2 & v0.2 §3.3：自定义模板同步初始化，防异步刷新竞态回退）
  const [builtinTemplates, setBuiltinTemplates] = useState<TemplatePreset[]>([]);
  const [customTemplates, setCustomTemplates] = useState<TemplatePreset[]>(() =>
    loadCustomTemplates(),
  );
  const customTemplatesRef = useRef<TemplatePreset[]>(customTemplates);
  customTemplatesRef.current = customTemplates;

  const templates = useMemo<TemplatePreset[]>(
    () => [
      ...builtinTemplates.map((tpl) => ({ ...tpl, builtin: true })),
      ...customTemplates.map((tpl) => ({ ...tpl, builtin: false })),
    ],
    [builtinTemplates, customTemplates],
  );

  const [activeTemplateId, setActiveTemplateId] = useState<string>(() => {
    if (IS_DEMO_MODE) return "";
    const snap = loadSessionSnapshot();
    if (snap?.active_template_id) return snap.active_template_id;
    return loadActiveTemplateId();
  });
  templatesRef.current = templates;
  activeTemplateIdRef.current = activeTemplateId;
  const [templateLoading, setTemplateLoading] = useState(true);
  const [templateError, setTemplateError] = useState(false);
  const [customSchemas, setCustomSchemas] = useState<Record<string, SchemaField[]>>(() =>
    loadCustomSchemas(),
  );
  const [pendingSyncByTemplate, setPendingSyncByTemplate] = useState<
    Record<string, PendingTemplateSync>
  >({});
  const [sessionHydrated, setSessionHydrated] = useState(IS_DEMO_MODE);
  const sessionIdRef = useRef<string | null>(null);
  const pendingRecovery = useRef<PersistedDocSnapshot[]>([]);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const docsRef = useRef<DocState[]>(docs);
  docsRef.current = docs;

  // 内置模板字段覆盖与用户自建模板分键持久化（避免双数据源冲突）
  useEffect(() => {
    saveCustomSchemas(customSchemas);
  }, [customSchemas]);

  useEffect(() => {
    saveCustomTemplates(customTemplates);
  }, [customTemplates]);

  useEffect(() => {
    if (IS_DEMO_MODE || !activeTemplateId) return;
    saveActiveTemplateId(activeTemplateId);
  }, [activeTemplateId]);

  const isKnownTemplateId = useCallback((id: string | undefined | null): id is string => {
    if (!id) return false;
    if (BUILTIN_TEMPLATE_IDS.has(id)) return true;
    if (customTemplatesRef.current.some((tpl) => tpl.id === id)) return true;
    if (templatesRef.current.some((tpl) => tpl.id === id)) return true;
    return false;
  }, []);

  // 非 Demo 模式：页面刷新时核对后端 session_id，自动恢复同一次运行周期内的 PDF 与校对结果
  useEffect(() => {
    if (IS_DEMO_MODE) return;
    const ctrl = new AbortController();

    fetchSessionDocuments(ctrl.signal)
      .then(async (session) => {
        if (ctrl.signal.aborted) return;
        sessionIdRef.current = session.session_id;
        const saved = loadSessionSnapshot();

        if (!saved || saved.session_id !== session.session_id || saved.docs.length === 0) {
          clearSessionSnapshot();
          setSessionHydrated(true);
          return;
        }

        const liveIds = new Set(session.doc_ids);
        const candidates = saved.docs.filter((d) => liveIds.has(d.doc_id));
        if (candidates.length === 0) {
          clearSessionSnapshot();
          setSessionHydrated(true);
          return;
        }

        const settled = await Promise.allSettled(
          candidates.map((item) => fetchDocument(item.doc_id, ctrl.signal)),
        );
        if (ctrl.signal.aborted) return;

        const restored: DocState[] = [];
        for (let i = 0; i < candidates.length; i += 1) {
          const outcome = settled[i];
          if (outcome.status !== "fulfilled") continue;
          const parsed = outcome.value;
          const snap = candidates[i];
          const normalizedStatus =
            snap.status === "extracting"
              ? Object.keys(snap.fields).length > 0
                ? "extracted"
                : "parsed"
              : snap.status;
          const candidateTplId = snap.template_id || saved.active_template_id || undefined;
          const tplStillValid = !candidateTplId || isKnownTemplateId(candidateTplId);

          restored.push({
            doc_id: parsed.doc_id,
            filename: parsed.filename,
            template_id: tplStillValid ? candidateTplId : "invoice",
            page_count: parsed.page_count,
            pages: parsed.pages,
            blocks: parsed.blocks,
            warnings: mergeWarnings(parsed.warnings, tplStillValid ? snap.warnings : []),
            status: tplStillValid ? normalizedStatus : (parsed.pages.length > 0 ? "parsed" : normalizedStatus),
            error: tplStillValid ? snap.error : undefined,
            fields: tplStillValid ? snap.fields : {},
            verified: tplStillValid ? snap.verified : false,
          });
        }

        // A transient fetch failure must not erase edits for the unavailable documents.
        pendingRecovery.current = candidates.filter((_, i) => settled[i].status === "rejected");
        if (pendingRecovery.current.length) showToast(tRef.current("toast.restorePending"));
        if (restored.length > 0 && docsRef.current.length === 0) {
          const nextActiveId =
            saved.active_doc_id && restored.some((d) => d.doc_id === saved.active_doc_id)
              ? saved.active_doc_id
              : restored[0].doc_id;
          const nextActiveDoc = restored.find((d) => d.doc_id === nextActiveId);
          const restoredTplId =
            nextActiveDoc?.template_id ||
            (isKnownTemplateId(saved.active_template_id) ? saved.active_template_id : "invoice");
          if (restoredTplId) {
            setActiveTemplateId(restoredTplId);
          }
          replaceDocs(restored, nextActiveId);
        } else if (restored.length > 0) {
          // Files imported while the previous queue was loading keep their selection.
          replaceDocs([...restored, ...docsRef.current], activeIdRef.current);
        }
        setSessionHydrated(true);
      })
      .catch(() => {
        // 网络错误或 aborted 时不清除已有快照，避免误删
      });

    return () => ctrl.abort();
  }, [replaceDocs, isKnownTemplateId, showToast]);

  // 非 Demo 模式：同步文档状态与校对结果到 localStorage（仅存轻量元数据，不含 pages/blocks）
  useEffect(() => {
    if (IS_DEMO_MODE || !sessionHydrated || !sessionIdRef.current) return;
    saveSessionSnapshot(sessionIdRef.current, activeTemplateId, activeId, docs, pendingRecovery.current);
  }, [sessionHydrated, activeTemplateId, activeId, docs]);

  // 离线 Demo 数据包与各模板会话缓存（切换模板保留当次人工编辑）
  const demoBundleRef = useRef<DemoBundle | null>(null);
  const demoDocsCacheRef = useRef<Record<string, DocState[]>>({});
  const [demoPdfFiles, setDemoPdfFiles] = useState<Record<string, string> | undefined>(undefined);

  const loadTemplates = useCallback(() => {
    setTemplateLoading(true);
    setTemplateError(false);

    if (IS_DEMO_MODE) {
      let alive = true;
      import("./data/demoData")
        .then((mod) => {
          if (!alive) return;
          const bundle = mod.DEMO_BUNDLE;
          demoBundleRef.current = bundle;
          setDemoPdfFiles(bundle.pdfFiles);
          const builtins = bundle.templates.map((tpl) => ({ ...tpl, builtin: true }));
          setBuiltinTemplates(builtins);
          const validIds = new Set([
            ...builtins.map((t) => t.id),
            ...customTemplatesRef.current.map((t) => t.id),
          ]);
          const firstId = builtins[0]?.id ?? customTemplatesRef.current[0]?.id ?? "";
          const nextId =
            activeTemplateIdRef.current && validIds.has(activeTemplateIdRef.current)
              ? activeTemplateIdRef.current
              : firstId;
          setActiveTemplateId(nextId);
          if (nextId) {
            const seed =
              demoDocsCacheRef.current[nextId] ?? cloneDocs(bundle.docsByTemplate[nextId] ?? []);
            demoDocsCacheRef.current[nextId] = seed;
            replaceDocs(seed, seed[0]?.doc_id ?? null);
          }
        })
        .catch(() => {
          if (!alive) return;
          setTemplateError(true);
          showToast(tRef.current("toast.templateError"));
        })
        .finally(() => {
          if (alive) setTemplateLoading(false);
        });
      return () => {
        alive = false;
      };
    }

    const ctrl = new AbortController();
    fetchTemplates(ctrl.signal)
      .then((res) => {
        const builtins = res.templates.map((tpl) => ({ ...tpl, builtin: true }));
        setBuiltinTemplates(builtins);
        const validIds = new Set([
          ...builtins.map((tpl) => tpl.id),
          ...customTemplatesRef.current.map((tpl) => tpl.id),
        ]);
        const fallbackId = builtins[0]?.id ?? customTemplatesRef.current[0]?.id ?? "";
        setActiveTemplateId((cur) => {
          if (cur && validIds.has(cur)) return cur;
          return fallbackId;
        });
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setTemplateError(true);
        showToast(tRef.current("toast.templateError"));
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setTemplateLoading(false);
      });
    return () => ctrl.abort();
  }, [showToast, replaceDocs]);

  useEffect(() => {
    return loadTemplates();
  }, [loadTemplates]);

  const getRawSchemaForTemplate = useCallback(
    (templateId: string): SchemaField[] => {
      const tpl = templates.find((item) => item.id === templateId);
      if (!tpl) return [];
      if (tpl.builtin === false) return tpl.schema;
      return customSchemas[templateId] ?? tpl.schema;
    },
    [templates, customSchemas],
  );

  const getSchemaForTemplate = useCallback(
    (templateId: string): SchemaField[] => projectSchema(getRawSchemaForTemplate(templateId), lang),
    [getRawSchemaForTemplate, lang],
  );

  const resolveDocTemplateId = useCallback(
    (doc: DocState | null | undefined): string => {
      if (
        doc?.template_id &&
        (templates.some((tpl) => tpl.id === doc.template_id) ||
          (templateLoading && BUILTIN_TEMPLATE_IDS.has(doc.template_id)))
      ) {
        return doc.template_id;
      }
      return activeTemplateId;
    },
    [templates, templateLoading, activeTemplateId],
  );

  const activeTemplate = useMemo(
    () => templates.find((tpl) => tpl.id === activeTemplateId) ?? templates[0] ?? null,
    [templates, activeTemplateId],
  );
  const rawActiveSchema = useMemo(
    () => (activeTemplate ? getRawSchemaForTemplate(activeTemplate.id) : []),
    [activeTemplate, getRawSchemaForTemplate],
  );
  const activeSchema = useMemo(
    () => projectSchema(rawActiveSchema, lang),
    [rawActiveSchema, lang],
  );
  const activeTemplateName = activeTemplate
    ? lang === "en"
      ? activeTemplate.name_en
      : activeTemplate.name
    : "";

  const isSchemaCustomized = Boolean(
    activeTemplate && (activeTemplate.builtin === false || customSchemas[activeTemplate.id]),
  );

  // 汇总表与导出仅针对当前模板绑定的文档（本地模式避免跨分类串列）
  const templateDocs = useMemo(() => {
    if (IS_DEMO_MODE) return docs;
    if (!activeTemplate) return docs;
    return docs.filter((d) => resolveDocTemplateId(d) === activeTemplate.id);
  }, [docs, activeTemplate, resolveDocTemplateId]);

  const [collapsed, setCollapsed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [compact, setCompact] = useState(() => matchMedia("(max-width: 960px)").matches);
  const [stacked, setStacked] = useState(() => matchMedia("(max-width: 720px)").matches);
  const [queueOpen, setQueueOpen] = useState(false);
  const sidebarHidden = compact ? !queueOpen : collapsed;

  useEffect(() => {
    const update = () => {
      setCompact(matchMedia("(max-width: 960px)").matches);
      setStacked(matchMedia("(max-width: 720px)").matches);
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const openImport = () => {
    if (IS_DEMO_MODE) setLocalModalOpen(true);
    else fileInput.current?.click();
  };
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [viewMode, setViewMode] = useState<DataViewMode>("form");
  const [filterWarningsOnly, setFilterWarningsOnly] = useState(false);
  const [activeFieldKey, setActiveFieldKey] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const focusSeqRef = useRef(0);

  // 可拖拽左右分割线状态
  const splitAreaRef = useRef<HTMLDivElement>(null);
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT_RATIO);
  const preExpandSplitRef = useRef<number | null>(null);
  const [resizing, setResizing] = useState(false);
  const dragActiveRef = useRef(false);

  const active = docs.find((d) => d.doc_id === activeId) ?? null;

  // 切换模板或文档后保持 activeFieldKey 有效
  useEffect(() => {
    if (activeSchema.length === 0) {
      setActiveFieldKey(null);
      return;
    }
    setActiveFieldKey((cur) => {
      if (cur && activeSchema.some((s) => s.key === cur)) return cur;
      return activeSchema[0].key;
    });
  }, [activeSchema]);

  const issueFocus = useCallback((docId: string, fieldKey: string, citationIndex = 0, fromBbox = false) => {
    focusSeqRef.current += 1;
    setActiveFieldKey(fieldKey);
    setFocusRequest({ docId, key: fieldKey, citationIndex, token: focusSeqRef.current, fromBbox });
  }, []);

  // 右侧字段选择 -> 左侧居中高亮
  const handleSelectFieldFromForm = useCallback(
    (fieldKey: string, citationIndex = 0) => {
      if (!active) {
        setActiveFieldKey(fieldKey);
        return;
      }
      issueFocus(active.doc_id, fieldKey, citationIndex, false);
    },
    [active, issueFocus],
  );

  // 左侧 PDF 高亮框点击 -> 右侧同步定位字段 / 汇总表单元格
  const handleSelectFieldFromPdf = useCallback(
    (fieldKey: string, fromBbox: boolean) => {
      if (!active) return;
      issueFocus(active.doc_id, fieldKey, 0, fromBbox);
      if (fromBbox) {
        if (viewMode === "form" && filterWarningsOnly && !isFieldNeedsReview(active.fields[fieldKey])) {
          setFilterWarningsOnly(false);
        }
        const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
        requestAnimationFrame(() => {
          if (viewMode === "form") {
            const card = document.querySelector<HTMLElement>(`.field-card[data-key="${CSS.escape(fieldKey)}"]`);
            card?.scrollIntoView({ behavior, block: "center" });
          } else {
            const cell = document.querySelector<HTMLElement>(
              `.data-grid td[data-doc="${CSS.escape(active.doc_id)}"][data-key="${CSS.escape(fieldKey)}"]`,
            );
            cell?.scrollIntoView({ behavior, block: "center", inline: "center" });
          }
        });
      }
    },
    [active, issueFocus, viewMode, filterWarningsOnly],
  );

  // 汇总表单击单元格 / 切换文档（跨模板时自动同步顶栏模板）
  const handleSelectDocCell = useCallback(
    (docId: string, fieldKey?: string) => {
      const target = docs.find((d) => d.doc_id === docId);
      const targetTplId = resolveDocTemplateId(target);
      if (!IS_DEMO_MODE && targetTplId && targetTplId !== activeTemplateId) {
        setActiveTemplateId(targetTplId);
        setFilterWarningsOnly(false);
      }
      const targetSchema = getSchemaForTemplate(targetTplId);
      setActiveId(docId);
      if (fieldKey) {
        issueFocus(docId, fieldKey, 0, false);
      } else {
        const key =
          (activeFieldKey && targetSchema.some((s) => s.key === activeFieldKey) ? activeFieldKey : null) ??
          targetSchema.find((s) => isFieldNeedsReview(target?.fields[s.key]))?.key ??
          targetSchema[0]?.key;
        if (key) issueFocus(docId, key, 0, false);
      }
    },
    [setActiveId, docs, activeFieldKey, activeTemplateId, resolveDocTemplateId, getSchemaForTemplate, issueFocus],
  );

  const handleSelectSidebarDoc = useCallback(
    (docId: string) => {
      const target = docs.find((d) => d.doc_id === docId);
      const targetTplId = resolveDocTemplateId(target);
      if (!IS_DEMO_MODE && targetTplId && targetTplId !== activeTemplateId) {
        setActiveTemplateId(targetTplId);
        setFilterWarningsOnly(false);
      }
      const targetSchema = getSchemaForTemplate(targetTplId);
      setActiveId(docId);
      const warnKey = targetSchema.find((s) => isFieldNeedsReview(target?.fields[s.key]))?.key;
      const nextKey = warnKey ?? targetSchema[0]?.key;
      if (nextKey) issueFocus(docId, nextKey, 0, false);
    },
    [setActiveId, docs, activeTemplateId, resolveDocTemplateId, getSchemaForTemplate, issueFocus],
  );

  // 切换模板：Demo 模式切换示例队列；本地模式仅切换到该模板下的文档，避免跨分类误报“补提”
  const handleSelectTemplate = useCallback(
    (nextId: string) => {
      if (nextId === activeTemplateId) return;
      if (IS_DEMO_MODE && demoBundleRef.current) {
        if (activeTemplateId) {
          demoDocsCacheRef.current[activeTemplateId] = docs;
        }
        const nextDocs =
          demoDocsCacheRef.current[nextId] ??
          cloneDocs(demoBundleRef.current.docsByTemplate[nextId] ?? []);
        demoDocsCacheRef.current[nextId] = nextDocs;
        setActiveTemplateId(nextId);
        setFilterWarningsOnly(false);
        replaceDocs(nextDocs, nextDocs[0]?.doc_id ?? null);
        return;
      }
      setActiveTemplateId(nextId);
      if (sidebarFilterRef.current !== "all") setSidebarFilter(nextId);
      setFilterWarningsOnly(false);
      const current = docs.find((d) => d.doc_id === activeId);
      if (!current || resolveDocTemplateId(current) !== nextId) {
        const firstMatch = docs.find((d) => d.template_id === nextId);
        setActiveId(firstMatch?.doc_id ?? null);
      }
    },
    [activeTemplateId, docs, activeId, resolveDocTemplateId, setActiveId, replaceDocs],
  );

  // 手动修改单篇文档所属模板分类
  const handleChangeDocTemplate = useCallback(
    (docId: string, nextTplId: string) => {
      if (IS_DEMO_MODE) return;
      const target = docs.find((d) => d.doc_id === docId);
      if (!target) return;
      const tpl = templates.find((item) => item.id === nextTplId);
      if (!tpl) return;
      const hadFields = setDocTemplate(docId, nextTplId);
      if (docId === activeId) {
        setActiveTemplateId(nextTplId);
        setFilterWarningsOnly(false);
      }
      const tplLabel = lang === "en" ? tpl.name_en : tpl.name;
      showToast(
        hadFields
          ? t("toast.docTemplateChangedReextract", { name: target.filename, tpl: tplLabel })
          : t("toast.docTemplateChanged", { name: target.filename, tpl: tplLabel }),
      );
    },
    [docs, templates, setDocTemplate, activeId, lang, showToast, t],
  );

  // 删除文档：若删除当前选中项且相邻文档属其他模板，同步顶栏模板
  const handleRemoveDoc = useCallback(
    (docId: string) => {
      if (!IS_DEMO_MODE && docId === activeId) {
        const idx = docs.findIndex((d) => d.doc_id === docId);
        const remaining = docs.filter((d) => d.doc_id !== docId);
        const nextDoc = remaining[Math.min(idx, remaining.length - 1)];
        if (nextDoc?.template_id && templates.some((tpl) => tpl.id === nextDoc.template_id)) {
          setActiveTemplateId(nextDoc.template_id);
        }
      }
      removeDoc(docId);
    },
    [activeId, docs, templates, removeDoc],
  );

  // 切换左侧分类筛选条（带计数）
  const handleChangeSidebarFilter = useCallback(
    (nextFilter: string) => {
      setSidebarFilter(nextFilter);
      if (nextFilter === "all") return;
      setActiveTemplateId(nextFilter);
      setFilterWarningsOnly(false);
      const current = docs.find((d) => d.doc_id === activeId);
      if (!current || resolveDocTemplateId(current) !== nextFilter) {
        const firstMatch = docs.find((d) => resolveDocTemplateId(d) === nextFilter);
        setActiveId(firstMatch?.doc_id ?? null);
      }
    },
    [docs, activeId, resolveDocTemplateId, setActiveId],
  );

  // 按模板维度记录 Schema 变更 Diff（仅对已有提取文档的模板触发非阻塞确认条）
  const recordTemplateSchemaDiff = useCallback(
    (tplId: string, prevRaw: SchemaField[], nextRaw: SchemaField[]) => {
      const { addedKeys, changedKeys } = diffRawSchemas(prevRaw, nextRaw);
      const nextKeySet = new Set(nextRaw.map((f) => f.key));
      const tplDocsForCheck = IS_DEMO_MODE
        ? tplId === activeTemplateIdRef.current
          ? docsRef.current
          : (demoDocsCacheRef.current[tplId] ?? demoBundleRef.current?.docsByTemplate[tplId] ?? [])
        : docsRef.current.filter((d) => resolveDocTemplateId(d) === tplId);
      const hasExtractedDocs = tplDocsForCheck.some(
        (d) => Object.keys(d.fields).length > 0 && !d.doc_id.startsWith("local_"),
      );

      setPendingSyncByTemplate((prev) => {
        const existing = prev[tplId];
        if (!hasExtractedDocs) {
          if (!existing) return prev;
          const next = { ...prev };
          delete next[tplId];
          return next;
        }
        const mergedAdded = Array.from(
          new Set([...(existing?.addedKeys ?? []), ...addedKeys]),
        ).filter((k) => nextKeySet.has(k));
        const addedSet = new Set(mergedAdded);
        const mergedChanged = Array.from(
          new Set([...(existing?.changedKeys ?? []), ...changedKeys]),
        ).filter((k) => nextKeySet.has(k) && !addedSet.has(k));

        if (mergedAdded.length === 0 && mergedChanged.length === 0) {
          if (!existing) return prev;
          const next = { ...prev };
          delete next[tplId];
          return next;
        }
        return {
          ...prev,
          [tplId]: {
            templateId: tplId,
            addedKeys: mergedAdded,
            changedKeys: mergedChanged,
            source: "modal",
          },
        };
      });
    },
    [resolveDocTemplateId],
  );

  // 保存 Schema 编辑（区分存储边界：内置模板写 citegrid_custom_schemas，自定义模板直接写自身 schema）
  const handleApplySchemas = useCallback(
    (updates: Record<string, SchemaField[]>) => {
      const updatedIds = Object.keys(updates);
      if (updatedIds.length === 0) return;

      const builtinUpdates: Record<string, SchemaField[]> = {};
      const customUpdates: Record<string, SchemaField[]> = {};
      for (const [tplId, nextSchema] of Object.entries(updates)) {
        const prevRaw = getRawSchemaForTemplate(tplId);
        recordTemplateSchemaDiff(tplId, prevRaw, nextSchema);
        const isCustom =
          customTemplatesRef.current.some((tpl) => tpl.id === tplId) ||
          templatesRef.current.find((tpl) => tpl.id === tplId)?.builtin === false;
        if (isCustom) {
          customUpdates[tplId] = nextSchema;
        } else {
          builtinUpdates[tplId] = nextSchema;
        }
      }

      if (Object.keys(builtinUpdates).length > 0) {
        setCustomSchemas((prev) => ({ ...prev, ...builtinUpdates }));
      }
      if (Object.keys(customUpdates).length > 0) {
        setCustomTemplates((prev) =>
          prev.map((tpl) =>
            customUpdates[tpl.id] ? { ...tpl, schema: customUpdates[tpl.id] } : tpl,
          ),
        );
      }

      const activeUpdated = activeTemplate ? updates[activeTemplate.id] : undefined;
      if (activeUpdated) {
        setActiveFieldKey((cur) =>
          cur && activeUpdated.some((s) => s.key === cur) ? cur : (activeUpdated[0]?.key ?? null),
        );
        showToast(t("schema.updated", { n: activeUpdated.length }));
      } else {
        const firstUpdated = updates[updatedIds[0]];
        showToast(t("schema.updated", { n: firstUpdated.length }));
      }
    },
    [activeTemplate, getRawSchemaForTemplate, recordTemplateSchemaDiff, showToast, t],
  );

  const handleResetSchema = useCallback(
    (templateId: string) => {
      if (!templateId) return;
      const builtinTpl = templatesRef.current.find(
        (tpl) => tpl.id === templateId && tpl.builtin !== false,
      );
      if (builtinTpl) {
        const prevRaw = getRawSchemaForTemplate(templateId);
        recordTemplateSchemaDiff(templateId, prevRaw, builtinTpl.schema);
      }
      setCustomSchemas((prev) => {
        if (!(templateId in prev)) return prev;
        const next = { ...prev };
        delete next[templateId];
        return next;
      });
      showToast(t("schema.resetDone"));
    },
    [getRawSchemaForTemplate, recordTemplateSchemaDiff, showToast, t],
  );

  // 新建 / AI 存为新模板 / 导入自定义模板
  const handleCreateCustomTemplate = useCallback(
    (newTpl: TemplatePreset, sampleDocId?: string | null) => {
      const normalized: TemplatePreset = {
        ...newTpl,
        builtin: false,
        created_at: newTpl.created_at || new Date().toISOString(),
      };
      setCustomTemplates((prev) =>
        prev.some((tpl) => tpl.id === normalized.id)
          ? prev.map((tpl) => (tpl.id === normalized.id ? normalized : tpl))
          : [...prev, normalized],
      );
      setCustomSchemas((prev) => {
        if (!(normalized.id in prev)) return prev;
        const next = { ...prev };
        delete next[normalized.id];
        return next;
      });

      if (IS_DEMO_MODE) {
        if (activeTemplateIdRef.current) {
          demoDocsCacheRef.current[activeTemplateIdRef.current] = docsRef.current;
        }
        const nextDocs = demoDocsCacheRef.current[normalized.id] ?? [];
        demoDocsCacheRef.current[normalized.id] = nextDocs;
        setActiveTemplateId(normalized.id);
        setFilterWarningsOnly(false);
        replaceDocs(nextDocs, nextDocs[0]?.doc_id ?? null);
        return;
      }

      let boundSampleDocId: string | null = null;
      if (sampleDocId) {
        const sampleDoc = docsRef.current.find((d) => d.doc_id === sampleDocId);
        if (sampleDoc && sampleDoc.status === "parsed" && Object.keys(sampleDoc.fields).length === 0) {
          setDocTemplate(sampleDoc.doc_id, normalized.id);
          boundSampleDocId = sampleDoc.doc_id;
        }
      }

      setActiveTemplateId(normalized.id);
      setFilterWarningsOnly(false);
      if (sidebarFilterRef.current !== "all" && sidebarFilterRef.current !== normalized.id) {
        setSidebarFilter("all");
      }
      if (boundSampleDocId) {
        setActiveId(boundSampleDocId);
      } else {
        const firstMatch = docsRef.current.find((d) => d.template_id === normalized.id);
        setActiveId(firstMatch?.doc_id ?? null);
      }
    },
    [replaceDocs, setDocTemplate, setActiveId],
  );

  // 重命名自定义模板
  const handleRenameCustomTemplate = useCallback(
    (templateId: string, nextName: string) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      setCustomTemplates((prev) =>
        prev.map((tpl) => {
          if (tpl.id !== templateId) return tpl;
          if (langRef.current === "en") {
            const syncZh =
              tpl.name === tpl.name_en || /^自定义模板(\s+\d+)?$/.test(tpl.name.trim());
            return { ...tpl, name_en: trimmed, name: syncZh ? trimmed : tpl.name };
          }
          const syncEn =
            tpl.name_en === tpl.name || /^Custom Template(\s+\d+)?$/i.test(tpl.name_en.trim());
          return { ...tpl, name: trimmed, name_en: syncEn ? trimmed : tpl.name_en };
        }),
      );
      showToast(t("schema.tpl.renamedToast", { name: trimmed }));
    },
    [showToast, t],
  );

  // 删除自定义模板（关联文档安全回退 template_id）
  const handleDeleteCustomTemplate = useCallback(
    (templateId: string) => {
      const target = customTemplatesRef.current.find((tpl) => tpl.id === templateId);
      if (!target) return;
      const targetLabel = langRef.current === "en" ? target.name_en : target.name;
      const remaining = templatesRef.current.filter((tpl) => tpl.id !== templateId);
      const fallbackTpl = remaining[0] ?? null;
      const fallbackId = fallbackTpl?.id ?? "";
      const fallbackLabel = fallbackTpl
        ? langRef.current === "en"
          ? fallbackTpl.name_en
          : fallbackTpl.name
        : "";

      setCustomTemplates((prev) => prev.filter((tpl) => tpl.id !== templateId));
      setPendingSyncByTemplate((prev) => {
        if (!(templateId in prev)) return prev;
        const next = { ...prev };
        delete next[templateId];
        return next;
      });
      delete demoDocsCacheRef.current[templateId];

      const reassignedCount =
        !IS_DEMO_MODE && fallbackId ? reassignDocsTemplate(templateId, fallbackId) : 0;

      if (sidebarFilterRef.current === templateId) {
        setSidebarFilter("all");
      }

      if (activeTemplateIdRef.current === templateId) {
        if (IS_DEMO_MODE && demoBundleRef.current && fallbackId) {
          const nextDocs =
            demoDocsCacheRef.current[fallbackId] ??
            cloneDocs(demoBundleRef.current.docsByTemplate[fallbackId] ?? []);
          demoDocsCacheRef.current[fallbackId] = nextDocs;
          setActiveTemplateId(fallbackId);
          setFilterWarningsOnly(false);
          replaceDocs(nextDocs, nextDocs[0]?.doc_id ?? null);
        } else {
          setActiveTemplateId(fallbackId);
          setFilterWarningsOnly(false);
          const nextDoc =
            docsRef.current.find(
              (d) => (d.template_id === templateId ? fallbackId : d.template_id) === fallbackId,
            ) ?? null;
          setActiveId(nextDoc?.doc_id ?? null);
        }
      }

      showToast(
        reassignedCount > 0
          ? t("schema.tpl.deletedWithDocsToast", {
              name: targetLabel,
              n: reassignedCount,
              fallback: fallbackLabel,
            })
          : t("schema.tpl.deletedToast", { name: targetLabel }),
      );
    },
    [reassignDocsTemplate, replaceDocs, setActiveId, showToast, t],
  );

  // 保存某个供应商槽位配置并立即设为当前启用
  const handleSaveModelProfile = useCallback(
    (provider: LLMProviderId, next: LLMConfig) => {
      setLlmStore((prev) => {
        const updated: LLMProfilesStore = {
          version: 1,
          active_provider: provider,
          profiles: {
            ...prev.profiles,
            [provider]: next,
          },
        };
        saveLlmProfilesStore(updated);
        return updated;
      });
      showToast(
        t("model.saved", { label: `${inferProviderLabel(next.base_url)} · ${next.model}` }),
      );
    },
    [showToast, t],
  );

  // 点击已配好的 Tab 立即切换当前启用模型
  const handleSwitchModelProvider = useCallback(
    (provider: LLMProviderId) => {
      const targetCfg = llmStore.profiles[provider];
      if (!targetCfg || !isProfileConfigured(provider, targetCfg)) return;
      const updated: LLMProfilesStore = {
        ...llmStore,
        active_provider: provider,
      };
      saveLlmProfilesStore(updated);
      setLlmStore(updated);
      showToast(
        t("model.switched", { label: `${inferProviderLabel(targetCfg.base_url)} · ${targetCfg.model}` }),
      );
    },
    [llmStore, showToast, t],
  );

  // 导入拦截（Demo 模式下提示本地运行）
  const handleAddFiles = useCallback(
    (list: FileList | File[]) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastUpload"));
        setLocalModalOpen(true);
        return;
      }
      const defaultTplId =
        sidebarFilter !== "all" && templates.some((tpl) => tpl.id === sidebarFilter)
          ? sidebarFilter
          : activeTemplateId;
      addFiles(list, defaultTplId);
    },
    [addFiles, sidebarFilter, templates, activeTemplateId, showToast, t],
  );

  // 提取操作（每份文档按自己绑定的模板 Schema 提取）
  const ensureLlmConfigured = useCallback(() => {
    if (llmConfigured) return true;
    showToast(t("model.unconfiguredToast"));
    setModelModalOpen(true);
    return false;
  }, [llmConfigured, showToast, t]);

  const handleExtractAll = useCallback(() => {
    if (IS_DEMO_MODE) {
      showToast(t("demo.toastExtract"));
      return;
    }
    if (!ensureLlmConfigured()) return;
    const ids = docs.map((d) => d.doc_id);
    const queued = enqueueExtract(
      ids,
      (d) => getSchemaForTemplate(resolveDocTemplateId(d)),
      llmConfig,
      (d) => resolveDocTemplateId(d),
      (d) => getRawSchemaForTemplate(resolveDocTemplateId(d)),
    );
    if (queued === 0) showToast(t("toast.noParsedDocs"));
  }, [docs, enqueueExtract, getSchemaForTemplate, getRawSchemaForTemplate, resolveDocTemplateId, llmConfig, ensureLlmConfigured, showToast, t]);

  const handleExtractDoc = useCallback(
    (docId: string) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      if (!ensureLlmConfigured()) return;
      const target = docs.find((d) => d.doc_id === docId);
      const tplId = resolveDocTemplateId(target);
      enqueueExtract(
        [docId],
        getSchemaForTemplate(tplId),
        llmConfig,
        tplId,
        getRawSchemaForTemplate(tplId),
      );
    },
    [docs, enqueueExtract, getSchemaForTemplate, getRawSchemaForTemplate, resolveDocTemplateId, llmConfig, ensureLlmConfigured, showToast, t],
  );

  const handleExtractFields = useCallback(
    (docId: string, fields: SchemaField[]) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      if (!ensureLlmConfigured()) return;
      if (fields.length === 0) return;
      const target = docs.find((d) => d.doc_id === docId);
      const tplId = resolveDocTemplateId(target);
      const rawByKey = new Map(getRawSchemaForTemplate(tplId).map((f) => [f.key, f]));
      const rawFields = fields.map((f) => rawByKey.get(f.key) ?? f);
      void extractFields(docId, fields, llmConfig, rawFields).then((res) => {
        if (!res) return;
        if (res.ok) {
          if (fields.length === 1) {
            showToast(t("toast.fieldExtractDone", { label: fields[0].label }));
          } else {
            showToast(t("toast.missingExtractDone", { n: res.count }));
          }
        } else {
          showToast(err(res.errorCode));
        }
      });
    },
    [docs, resolveDocTemplateId, getRawSchemaForTemplate, extractFields, llmConfig, ensureLlmConfigured, showToast, t, err],
  );

  // M5 校对台原地微调提取说明/类型：写回当前模板 Schema（同步清理 desc_en）-> 立即强制重抽当前格 -> 若同模板有其他已提取文档则顶部轻提示
  const handleTuneFieldAndReextract = useCallback(
    (docId: string, fieldKey: string, nextDesc: string, nextType: FieldType) => {
      const targetDoc = docsRef.current.find((d) => d.doc_id === docId);
      if (!targetDoc) return;
      const tplId = resolveDocTemplateId(targetDoc);
      if (!tplId) return;
      const prevRaw = getRawSchemaForTemplate(tplId);
      const origRawField = prevRaw.find((f) => f.key === fieldKey);
      if (!origRawField) return;

      const origShown = projectField(origRawField, lang);
      const updatedRawField = applySchemaFieldEdits(
        origRawField,
        {
          key: origRawField.key,
          label: origShown.label,
          type: nextType,
          desc: nextDesc,
        },
        lang,
      );
      const nextProjectedField = projectField(updatedRawField, lang);
      const nextRawSchema = prevRaw.map((f) => (f.key === fieldKey ? updatedRawField : f));

      const schemaChanged =
        origRawField.type !== updatedRawField.type ||
        origRawField.desc !== updatedRawField.desc ||
        origRawField.desc_en !== updatedRawField.desc_en;

      if (schemaChanged) {
        const isCustom =
          customTemplatesRef.current.some((tpl) => tpl.id === tplId) ||
          templatesRef.current.find((tpl) => tpl.id === tplId)?.builtin === false;
        if (isCustom) {
          setCustomTemplates((prev) =>
            prev.map((tpl) => (tpl.id === tplId ? { ...tpl, schema: nextRawSchema } : tpl)),
          );
        } else {
          setCustomSchemas((prev) => ({ ...prev, [tplId]: nextRawSchema }));
        }
      }

      if (IS_DEMO_MODE) {
        showToast(t("toast.tuneFieldSavedDemo", { label: nextProjectedField.label }));
        return;
      }

      const fingerprintChanged =
        computeFieldFingerprint(origRawField) !== computeFieldFingerprint(updatedRawField);

      if (!ensureLlmConfigured()) {
        if (fingerprintChanged) {
          recordTemplateSchemaDiff(tplId, prevRaw, nextRawSchema);
        }
        return;
      }

      if (fingerprintChanged) {
        const otherExtractedDocs = docsRef.current.filter(
          (d) =>
            d.doc_id !== docId &&
            resolveDocTemplateId(d) === tplId &&
            Object.keys(d.fields).length > 0 &&
            !d.doc_id.startsWith("local_") &&
            d.status !== "parsing" &&
            d.status !== "extracting",
        );
        if (otherExtractedDocs.length > 0) {
          setPendingSyncByTemplate((prev) => {
            const existing = prev[tplId];
            const nextKeySet = new Set(nextRawSchema.map((f) => f.key));
            const mergedAdded = (existing?.addedKeys ?? []).filter((k) => nextKeySet.has(k));
            const addedSet = new Set(mergedAdded);
            const mergedChanged = Array.from(
              new Set([...(existing?.changedKeys ?? []), fieldKey]),
            ).filter((k) => nextKeySet.has(k) && !addedSet.has(k));

            const keepInline =
              !existing ||
              (existing.source === "inline" &&
                existing.excludeDocId === docId &&
                mergedAdded.length === 0);

            return {
              ...prev,
              [tplId]: keepInline
                ? {
                    templateId: tplId,
                    addedKeys: [],
                    changedKeys: mergedChanged,
                    source: "inline",
                    excludeDocId: docId,
                    tunedFieldKey: mergedChanged.length === 1 ? fieldKey : undefined,
                  }
                : {
                    templateId: tplId,
                    addedKeys: mergedAdded,
                    changedKeys: mergedChanged,
                    source: "modal",
                  },
            };
          });
        }
      }

      void extractFields(docId, [nextProjectedField], llmConfig, [updatedRawField]).then((res) => {
        if (!res) return;
        if (res.ok) {
          showToast(t("toast.tuneFieldDone", { label: nextProjectedField.label }));
        } else {
          showToast(err(res.errorCode));
        }
      });
    },
    [
      resolveDocTemplateId,
      getRawSchemaForTemplate,
      lang,
      ensureLlmConfigured,
      recordTemplateSchemaDiff,
      extractFields,
      llmConfig,
      showToast,
      t,
      err,
    ],
  );

  const handleRetryDoc = useCallback(
    (docId: string) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      if (!ensureLlmConfigured()) return;
      const target = docs.find((d) => d.doc_id === docId);
      const tplId = resolveDocTemplateId(target);
      retry(
        docId,
        getSchemaForTemplate(tplId),
        llmConfig,
        tplId,
        getRawSchemaForTemplate(tplId),
      );
    },
    [docs, retry, getSchemaForTemplate, getRawSchemaForTemplate, resolveDocTemplateId, llmConfig, ensureLlmConfigured, showToast, t],
  );

  // 当前模板待补提 Schema 变更计算（驱动右侧校对区顶部非阻塞确认条）
  const activePendingSyncInfo = useMemo(() => {
    if (!activeTemplate) return null;
    const entry = pendingSyncByTemplate[activeTemplate.id];
    if (!entry) return null;
    const rawKeySet = new Set(rawActiveSchema.map((f) => f.key));
    const addedKeys = entry.addedKeys.filter((k) => rawKeySet.has(k));
    const changedKeys = entry.changedKeys.filter((k) => rawKeySet.has(k));
    if (addedKeys.length === 0 && changedKeys.length === 0) return null;

    const isInline = entry.source === "inline" && Boolean(entry.excludeDocId);
    const affectedDocs = templateDocs.filter(
      (d) =>
        (!isInline || d.doc_id !== entry.excludeDocId) &&
        Object.keys(d.fields).length > 0 &&
        !d.doc_id.startsWith("local_") &&
        d.status !== "parsing" &&
        d.status !== "extracting",
    );
    if (affectedDocs.length === 0) return null;

    const tunedFieldLabel =
      isInline && entry.tunedFieldKey
        ? activeSchema.find((f) => f.key === entry.tunedFieldKey)?.label
        : undefined;

    const banner: PendingSchemaSyncBanner = {
      templateId: activeTemplate.id,
      addedCount: addedKeys.length,
      changedCount: changedKeys.length,
      affectedDocCount: affectedDocs.length,
      canSyncCurrentDoc: Boolean(active && affectedDocs.some((d) => d.doc_id === active.doc_id)),
      source: isInline ? "inline" : "modal",
      tunedFieldLabel,
    };
    return {
      banner,
      targetKeys: [...addedKeys, ...changedKeys],
      affectedDocs,
    };
  }, [activeTemplate, pendingSyncByTemplate, rawActiveSchema, activeSchema, templateDocs, active]);

  const handleDismissPendingSync = useCallback(() => {
    if (!activeTemplate) return;
    setPendingSyncByTemplate((prev) => {
      if (!(activeTemplate.id in prev)) return prev;
      const next = { ...prev };
      delete next[activeTemplate.id];
      return next;
    });
  }, [activeTemplate]);

  const handleBatchSyncSchema = useCallback(
    (scope: "all" | "current", overwriteEdited: boolean) => {
      if (!activePendingSyncInfo || !activeTemplate) return;
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        setLocalModalOpen(true);
        return;
      }
      if (!ensureLlmConfigured()) return;

      const keySet = new Set(activePendingSyncInfo.targetKeys);
      const targetProjected = activeSchema.filter((f) => keySet.has(f.key));
      const targetRaw = rawActiveSchema.filter((f) => keySet.has(f.key));
      if (targetProjected.length === 0) {
        handleDismissPendingSync();
        return;
      }

      const targetDocs =
        scope === "current"
          ? active && activePendingSyncInfo.affectedDocs.some((d) => d.doc_id === active.doc_id)
            ? [active]
            : []
          : activePendingSyncInfo.affectedDocs;

      if (targetDocs.length === 0) {
        showToast(t("toast.noParsedDocs"));
        return;
      }

      const queued = enqueueIncrementalExtract(
        targetDocs.map((d) => ({
          docId: d.doc_id,
          fields: targetProjected,
          rawFields: targetRaw,
        })),
        llmConfig,
        { skipEdited: !overwriteEdited },
      );

      if (queued === 0) {
        showToast(t("toast.incrementalAllSkippedEdited"));
        return;
      }
      handleDismissPendingSync();
    },
    [
      activePendingSyncInfo,
      activeTemplate,
      activeSchema,
      rawActiveSchema,
      active,
      ensureLlmConfigured,
      enqueueIncrementalExtract,
      llmConfig,
      handleDismissPendingSync,
      showToast,
      t,
    ],
  );

  // 多文档汇总表列头整列补提 / 重提
  const handleExtractColumn = useCallback(
    (fieldKey: string, mode: ColumnExtractMode) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        setLocalModalOpen(true);
        return;
      }
      if (!ensureLlmConfigured()) return;

      const projectedField = activeSchema.find((f) => f.key === fieldKey);
      const rawField = rawActiveSchema.find((f) => f.key === fieldKey);
      if (!projectedField || !rawField) return;

      const extractableDocs = templateDocs.filter(
        (d) =>
          d.pages.length > 0 &&
          !d.doc_id.startsWith("local_") &&
          d.status !== "parsing" &&
          d.status !== "extracting",
      );

      let targetDocs: DocState[] = [];
      if (mode === "missing_or_stale") {
        targetDocs = extractableDocs.filter((d) => {
          const existing = d.fields[fieldKey];
          if (!existing) return true;
          return isFieldStale(existing, rawField) && !existing.edited;
        });
      } else if (mode === "skip_edited") {
        targetDocs = extractableDocs.filter((d) => !d.fields[fieldKey]?.edited);
      } else {
        targetDocs = extractableDocs;
      }

      if (targetDocs.length === 0) {
        if (mode === "missing_or_stale") {
          showToast(t("toast.columnMissingOrStaleNone"));
        } else if (mode === "skip_edited" && extractableDocs.length > 0) {
          showToast(t("toast.incrementalAllSkippedEdited"));
        } else {
          showToast(t("toast.columnNoEligible"));
        }
        return;
      }

      const queued = enqueueIncrementalExtract(
        targetDocs.map((d) => ({
          docId: d.doc_id,
          fields: [projectedField],
          rawFields: [rawField],
        })),
        llmConfig,
        { skipEdited: mode !== "force" },
      );

      if (queued === 0) {
        showToast(t("toast.columnNoEligible"));
      }
    },
    [
      activeSchema,
      rawActiveSchema,
      templateDocs,
      ensureLlmConfigured,
      enqueueIncrementalExtract,
      llmConfig,
      showToast,
      t,
    ],
  );

  // 一键重试批量增量抽取失败文档
  const handleRetryFailedIncremental = useCallback(() => {
    if (!failedIncremental || failedIncremental.tasks.length === 0) return;
    if (IS_DEMO_MODE) {
      showToast(t("demo.toastExtract"));
      setLocalModalOpen(true);
      return;
    }
    if (!ensureLlmConfigured()) return;

    const retryTasks = failedIncremental.tasks.map((task) => ({
      docId: task.docId,
      fields: projectSchema(task.rawFields, lang),
      rawFields: task.rawFields,
    }));
    const queued = enqueueIncrementalExtract(retryTasks, llmConfig, {
      skipEdited: failedIncremental.skipEdited,
    });
    if (queued === 0) {
      dismissFailedIncremental();
      showToast(t("toast.noParsedDocs"));
    }
  }, [
    failedIncremental,
    lang,
    ensureLlmConfigured,
    enqueueIncrementalExtract,
    llmConfig,
    dismissFailedIncremental,
    showToast,
    t,
  ]);

  // 校对操作
  const handleConfirmField = useCallback(
    (docId: string, fieldKey: string) => {
      confirmField(docId, fieldKey);
      showToast(t("toast.confirmed"));
    },
    [confirmField, showToast, t],
  );

  const handleRestoreField = useCallback(
    (docId: string, fieldKey: string) => {
      restoreField(docId, fieldKey);
      showToast(t("toast.restored"));
    },
    [restoreField, showToast, t],
  );

  const handleToggleVerified = useCallback(() => {
    if (!active) return;
    const nextVal = !active.verified;
    setVerified(active.doc_id, nextVal);
    showToast(nextVal ? t("toast.verified", { name: active.filename }) : t("toast.unverified"));
  }, [active, setVerified, showToast, t]);

  const handleApproveAndNext = useCallback(() => {
    if (!active) return;
    setVerified(active.doc_id, true);
    const sameIdx = templateDocs.findIndex((d) => d.doc_id === active.doc_id);
    const nextInSameTpl =
      templateDocs.find((d, i) => i > sameIdx && !d.verified) ??
      templateDocs.find((d) => d.doc_id !== active.doc_id && !d.verified);
    const nextUnverified =
      nextInSameTpl ?? docs.find((d) => d.doc_id !== active.doc_id && !d.verified);

    if (nextUnverified) {
      const nextTplId = resolveDocTemplateId(nextUnverified);
      if (!IS_DEMO_MODE && nextTplId && nextTplId !== activeTemplateId) {
        setActiveTemplateId(nextTplId);
        setFilterWarningsOnly(false);
      }
      const nextSchema = getSchemaForTemplate(nextTplId);
      const warnKey = nextSchema.find((s) => isFieldNeedsReview(nextUnverified.fields[s.key]))?.key;
      const nextKey = warnKey ?? nextSchema[0]?.key;
      setActiveId(nextUnverified.doc_id);
      if (nextKey) issueFocus(nextUnverified.doc_id, nextKey, 0, false);
      showToast(t("toast.nextDoc", { name: nextUnverified.filename }));
    } else {
      showToast(t("toast.allVerified"));
    }
  }, [active, setVerified, templateDocs, docs, resolveDocTemplateId, activeTemplateId, getSchemaForTemplate, setActiveId, issueFocus, showToast, t]);

  const handleJumpNextWarning = useCallback(() => {
    if (!active) return;
    const warnKeys = activeSchema
      .map((s) => s.key)
      .filter((k) => isFieldNeedsReview(active.fields[k]));
    if (warnKeys.length > 0) {
      const curIdx = activeFieldKey ? warnKeys.indexOf(activeFieldKey) : -1;
      const nextKey = warnKeys[(curIdx + 1) % warnKeys.length];
      issueFocus(active.doc_id, nextKey, 0, false);
      requestAnimationFrame(() => {
        const inp = document.querySelector<HTMLInputElement>(`.field-card[data-key="${CSS.escape(nextKey)}"] input`);
        inp?.focus();
      });
      return;
    }
    const otherDoc =
      templateDocs.find(
        (d) => d.doc_id !== active.doc_id && Object.values(d.fields).some((f) => isFieldNeedsReview(f)),
      ) ??
      docs.find(
        (d) => d.doc_id !== active.doc_id && Object.values(d.fields).some((f) => isFieldNeedsReview(f)),
      );
    if (otherDoc) {
      const otherTplId = resolveDocTemplateId(otherDoc);
      if (!IS_DEMO_MODE && otherTplId && otherTplId !== activeTemplateId) {
        setActiveTemplateId(otherTplId);
        setFilterWarningsOnly(false);
      }
      const otherSchema = getSchemaForTemplate(otherTplId);
      const k = otherSchema.find((s) => isFieldNeedsReview(otherDoc.fields[s.key]))?.key;
      setActiveId(otherDoc.doc_id);
      if (k) {
        issueFocus(otherDoc.doc_id, k, 0, false);
        requestAnimationFrame(() => {
          document.querySelector<HTMLInputElement>(`.field-card[data-key="${CSS.escape(k)}"] input`)?.focus();
        });
      }
      showToast(t("toast.jumpWarnDoc", { name: otherDoc.filename }));
    } else {
      showToast(t("toast.allCleared"));
    }
  }, [active, activeSchema, activeFieldKey, issueFocus, templateDocs, docs, resolveDocTemplateId, activeTemplateId, getSchemaForTemplate, setActiveId, showToast, t]);

  const handleUpdateField = useCallback(
    (docId: string, fieldKey: string, rawText: string, type: FieldType) => {
      updateFieldValue(docId, fieldKey, rawText, type);
    },
    [updateFieldValue],
  );

  // 分割线拖拽事件
  const handleResizerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    preExpandSplitRef.current = null;
    dragActiveRef.current = true;
    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleResizerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragActiveRef.current || !splitAreaRef.current) return;
    const rect = splitAreaRef.current.getBoundingClientRect();
    const length = stacked ? rect.height : rect.width;
    const extent = stacked ? rect.bottom - e.clientY : rect.right - e.clientX;
    if (length > 0) setSplitRatio(clampSplit((extent / length) * 100));
  };

  const handleResizerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragActiveRef.current) return;
    dragActiveRef.current = false;
    setResizing(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleResizerDoubleClick = () => {
    setSplitRatio(DEFAULT_SPLIT_RATIO);
    showToast(t("toast.splitReset"));
  };

  const handleResizerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === (stacked ? "ArrowUp" : "ArrowLeft")) {
      e.preventDefault();
      setSplitRatio((v) => clampSplit(v + 2));
    } else if (e.key === (stacked ? "ArrowDown" : "ArrowRight")) {
      e.preventDefault();
      setSplitRatio((v) => clampSplit(v - 2));
    }
  };

  const handleToggleExpandGrid = useCallback(() => {
    if (!collapsed) {
      preExpandSplitRef.current = splitRatio;
      setCollapsed(true);
      setSplitRatio((cur) => Math.max(cur, 58));
    } else {
      setCollapsed(false);
      if (preExpandSplitRef.current !== null) {
        const prevRatio = preExpandSplitRef.current;
        preExpandSplitRef.current = null;
        setSplitRatio(prevRatio);
      }
    }
  }, [collapsed, splitRatio]);

  // 快捷键：⌘↵ / Ctrl+Enter 通过并下一份；↑↓ 切换字段并联动高亮
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]")) return;
      if (compact && queueOpen) {
        if (e.key === "Escape") setQueueOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (document.activeElement?.closest(".field-tune-box")) return;
        e.preventDefault();
        handleApproveAndNext();
        return;
      }
      if (viewMode === "form" && active && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        const tag = document.activeElement?.tagName;
        if (tag === "SELECT" || tag === "TEXTAREA") return;
        const visible = filterWarningsOnly
          ? activeSchema.filter((s) => isFieldNeedsReview(active.fields[s.key]))
          : activeSchema;
        if (visible.length === 0) return;
        const keys = visible.map((s) => s.key);
        const idx = activeFieldKey ? keys.indexOf(activeFieldKey) : -1;
        const nextIdx =
          e.key === "ArrowDown"
            ? (idx + 1) % keys.length
            : (idx - 1 + keys.length) % keys.length;
        const nextKey = keys[nextIdx];
        e.preventDefault();
        issueFocus(active.doc_id, nextKey, 0, false);
        requestAnimationFrame(() => {
          const card = document.querySelector<HTMLElement>(`.field-card[data-key="${CSS.escape(nextKey)}"]`);
          if (document.activeElement?.matches(".field-input")) {
            card?.querySelector<HTMLInputElement>(".field-input")?.focus({ preventScroll: true });
          }
          card?.scrollIntoView({ block: "nearest" });
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [compact, queueOpen, handleApproveAndNext, viewMode, active, filterWarningsOnly, activeSchema, activeFieldKey, issueFocus]);

  // 整个窗口接收拖拽上传
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      setDraggingFiles(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDraggingFiles(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDraggingFiles(false);
      if (e.dataTransfer?.files.length) handleAddFiles(e.dataTransfer.files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [handleAddFiles]);

  return (
    <div className="app-shell">
      <TopBar
        templates={templates}
        activeTemplateId={activeTemplate?.id ?? activeTemplateId}
        activeFieldCount={activeSchema.length}
        isSchemaCustomized={isSchemaCustomized}
        templateLoading={templateLoading}
        templateError={templateError}
        llmConfig={llmConfig}
        llmConfigured={llmConfigured}
        canExport={templateDocs.length > 0 && activeSchema.length > 0}
        onSelectTemplate={handleSelectTemplate}
        onRetryTemplates={loadTemplates}
        onOpenModelModal={() => setModelModalOpen(true)}
        onOpenSchemaModal={() => setSchemaModalOpen(true)}
        onOpenExportModal={() => setExportModalOpen(true)}
        onOpenLocalModal={() => setLocalModalOpen(true)}
      />
      <input type="file" accept=".pdf,application/pdf" multiple hidden ref={fileInput}
        onChange={(e) => {
          if (e.target.files?.length) {
            handleAddFiles(e.target.files);
            setQueueOpen(false);
          }
          e.target.value = "";
        }}
      />
      <main className="workspace">
        {compact && queueOpen && (
          <button className="queue-backdrop" aria-label={t("side.collapse")} onClick={() => setQueueOpen(false)} />
        )}
        <Sidebar
          docs={docs}
          activeId={activeId}
          templates={templates}
          activeTemplateId={activeTemplateId}
          filterTemplateId={sidebarFilter}
          collapsed={sidebarHidden}
          canExtract={activeSchema.length > 0}
          extractProgress={extractProgress}
          onToggle={() => compact ? setQueueOpen(false) : setCollapsed(true)}
          onSelect={(id) => { handleSelectSidebarDoc(id); setQueueOpen(false); }}
          onChangeFilter={handleChangeSidebarFilter}
          onSelectDemoTemplate={handleSelectTemplate}
          onChangeDocTemplate={handleChangeDocTemplate}
          onImport={openImport}
          onRemove={handleRemoveDoc}
          onRetry={handleRetryDoc}
          onExtractAll={handleExtractAll}
          onCancelExtract={cancelExtract}
          onOpenLocalModal={() => setLocalModalOpen(true)}
        />
        <div
          inert={compact && queueOpen}
          ref={splitAreaRef}
          className={`split-area${resizing ? " is-resizing" : ""}`}
          style={{ ["--right-pane-ratio" as string]: `${splitRatio}%` }}
        >
          <PdfPane
            doc={active}
            schema={activeSchema}
            sidebarCollapsed={sidebarHidden}
            onImport={openImport}
            onExpandSidebar={() => compact ? setQueueOpen(true) : setCollapsed(false)}
            activeFieldKey={activeFieldKey}
            focusRequest={focusRequest}
            onSelectField={handleSelectFieldFromPdf}
            demoPdfFiles={demoPdfFiles}
          />

          <div
            className={`split-resizer${resizing ? " dragging" : ""}`}
            role="separator"
            tabIndex={0}
            aria-orientation={stacked ? "horizontal" : "vertical"}
            aria-label={t("resizer.aria")}
            aria-valuemin={MIN_SPLIT_RATIO}
            aria-valuemax={MAX_SPLIT_RATIO}
            aria-valuenow={Math.round(splitRatio)}
            title={t("resizer.title")}
            onPointerDown={handleResizerPointerDown}
            onPointerMove={handleResizerPointerMove}
            onPointerUp={handleResizerPointerUp}
            onPointerCancel={handleResizerPointerUp}
            onDoubleClick={handleResizerDoubleClick}
            onKeyDown={handleResizerKeyDown}
          />

          <DataPane
            docs={templateDocs}
            activeDoc={active}
            schema={activeSchema}
            rawSchema={rawActiveSchema}
            templateName={activeTemplateName}
            viewMode={viewMode}
            filterWarningsOnly={filterWarningsOnly}
            activeFieldKey={activeFieldKey}
            canExtract={activeSchema.length > 0}
            extractProgress={extractProgress}
            extractingFieldKeys={active ? (extractingFields[active.doc_id] ?? EMPTY_EXTRACTING_KEYS) : EMPTY_EXTRACTING_KEYS}
            extractingFieldsByDoc={extractingFields}
            pendingSyncBanner={activePendingSyncInfo?.banner ?? null}
            failedIncremental={failedIncremental}
            onOpenSchema={() => setSchemaModalOpen(true)}
            onChangeView={setViewMode}
            onToggleFilterWarnings={() => setFilterWarningsOnly((v) => !v)}
            onJumpNextWarning={handleJumpNextWarning}
            onSelectField={handleSelectFieldFromForm}
            onSelectDocCell={handleSelectDocCell}
            onUpdateField={handleUpdateField}
            onConfirmField={handleConfirmField}
            onRestoreField={handleRestoreField}
            onExtractDoc={handleExtractDoc}
            onExtractFields={handleExtractFields}
            onTuneFieldAndReextract={handleTuneFieldAndReextract}
            onExtractColumn={handleExtractColumn}
            onBatchSyncSchema={handleBatchSyncSchema}
            onDismissPendingSync={handleDismissPendingSync}
            onRetryFailedIncremental={handleRetryFailedIncremental}
            onDismissFailedIncremental={dismissFailedIncremental}
            onCancelExtract={cancelExtract}
            onRetryDoc={handleRetryDoc}
            onToggleVerified={handleToggleVerified}
            onApproveAndNext={handleApproveAndNext}
            isGridExpanded={collapsed}
            onToggleExpandGrid={handleToggleExpandGrid}
          />
        </div>
        {draggingFiles && <div className="drop-overlay">{t("drop.hint")}</div>}
      </main>
      <SchemaModal
        open={schemaModalOpen}
        templates={templates}
        activeTemplateId={activeTemplate?.id ?? activeTemplateId}
        customSchemas={customSchemas}
        docs={docs}
        activeDocId={activeId}
        llmConfig={llmConfig}
        onEnsureLlmConfigured={ensureLlmConfigured}
        onOpenLocalModal={() => setLocalModalOpen(true)}
        onClose={() => setSchemaModalOpen(false)}
        onApply={handleApplySchemas}
        onResetDefault={handleResetSchema}
        onCreateCustomTemplate={handleCreateCustomTemplate}
        onRenameCustomTemplate={handleRenameCustomTemplate}
        onDeleteCustomTemplate={handleDeleteCustomTemplate}
        onNotify={showToast}
      />
      <ModelModal
        open={modelModalOpen}
        store={llmStore}
        onClose={() => setModelModalOpen(false)}
        onSaveProfile={handleSaveModelProfile}
        onSwitchActive={handleSwitchModelProvider}
      />
      <ExportModal
        open={exportModalOpen}
        docs={templateDocs}
        schema={activeSchema}
        onClose={() => setExportModalOpen(false)}
        onOpenLocalGuide={() => setLocalModalOpen(true)}
        onNotify={showToast}
      />
      <LocalRunModal
        open={localModalOpen}
        onClose={() => setLocalModalOpen(false)}
        onNotify={showToast}
      />
      <div
        ref={toastRef}
        className={`toast${toastOpen ? " show" : ""}`}
        role="status"
        aria-live="polite"
        {...({ popover: "manual" } as Record<string, string>)}
      >
        {toastMsg}
      </div>
    </div>
  );
}
