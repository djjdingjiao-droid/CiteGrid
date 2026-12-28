import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { workspaceTemplates, freezeBindings, syncGroup } from "./workspaceTemplates";
import { changedRule, directQueue, supportsDirect, type SyncMode } from "./incremental";
import { currentRule, type Trial } from "./extraction";
import { directExtraction, type DirectRun } from "./directExtraction";
import { nextConfigRevision, type ModelAccess } from "./smartRequest";
import { LLM_PROFILES_STORAGE_KEY } from "./fieldUtils";
import { BatchDialog } from "./components/BatchDialog";
import { useApplyBatch } from "./useApplyBatch";
import { deleteDocument, fetchTemplates } from "./api";
import { useDocumentImport, useImagePaste } from "./useDocumentImport";
import { ExtractionDialog, type ExtractionRequest } from "./components/ExtractionDialog";
import { nextReview } from "./review";
import { mergeCandidate } from "./rowAlignment";
import { useSelection } from "./useSelection";
import {
  checkPick,
  sampleTemplate,
  pickTransaction,
  type SelectionDraft,
  type PickOptions,
} from "./selection";
import { RegionEditor } from "./components/RegionEditor";
import { useRecognitionJobs } from "./useRecognitionJobs";
import { bindFileDrop } from "./fileDrop";
import { imageAccept } from "./documentV2";
import { deleteV2 } from "./clientV2";
import { MergeDialog } from "./components/ImportTools";
import { useResultSession } from "./useResultSession";
import type { Snapshot } from "./typesV2";
import {
  commitChange,
  attachResult,
  blockers,
  canExport,
  hasResult,
  isProtected,
  isV2,
  reviewCount,
  uid,
  updateDefinition,
} from "./resultReducer";
import {
  hasDefinition,
  loadTemplateLibrary,
  saveTemplateLibrary,
  templateDefinition,
  isExtended,
} from "./templateV2";
import { RequestRecovery } from "./components/RequestRecovery";
import { RecoveryNotice } from "./components/RecoveryNotice";
import { RecordTable } from "./components/RecordTable";
import { ResultExportModal } from "./components/ResultExportModal";
import { DataPane, type DataViewMode, type PendingSchemaSyncBanner } from "./components/DataPane";
import { ExportModal } from "./components/ExportModal";
import { LocalRunModal } from "./components/LocalRunModal";
import { OcrDialog } from "./components/OcrDialog";
import { ModelModal } from "./components/ModelModal";
import { PdfPane, type FocusRequest } from "./components/PdfPane";
import { SchemaModal } from "./components/SchemaModal";
import { Sidebar } from "./components/Sidebar";
import type { ColumnExtractMode } from "./components/SummaryGrid";
import { TopBar } from "./components/TopBar";
import { IS_DEMO_MODE, loadDemoData, loadDemoOrders } from "./config";
import type { DemoBundle } from "./data/demoData";
import {
  applySchemaFieldEdits,
  BUILTIN_TEMPLATE_IDS,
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
  parseFieldInput,
  projectField,
  projectSchema,
  saveActiveTemplateId,
  saveCustomSchemas,
  saveCustomTemplates,
  saveLlmProfilesStore,
} from "./fieldUtils";
import { enCount, useI18n } from "./i18n";
import type {
  DocState,
  FieldType,
  LLMConfig,
  LLMProfilesStore,
  LLMProviderId,
  SchemaField,
  TemplatePreset,
} from "./types";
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
    const el = toastRef.current as
      | (HTMLDivElement & {
          showPopover?: () => void;
          hidePopover?: () => void;
        })
      | null;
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
          const el = toastRef.current as
            | (HTMLDivElement & {
                hidePopover?: () => void;
              })
            | null;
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

  const directRun = useRef<DirectRun | undefined>(undefined);
  const {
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
  } = useDocuments(handleExtractFinished, {
    directRun,
    detectTemplate: handleDetectTemplate,
    onDocAutoClassified: handleDocAutoClassified,
  });

  // 5 槽位模型配置档案（仅存浏览器 localStorage: citegrid_llm_profiles，自动兼容迁移 citegrid_llm_config）
  const [llmStore, setLlmStore] = useState<LLMProfilesStore>(() =>
    IS_DEMO_MODE ? { version: 1, active_provider: "ollama", profiles: {} } : loadLlmProfilesStore(),
  );
  const llmConfig = useMemo(() => getActiveLlmConfig(llmStore), [llmStore]);
  const llmConfigured = useMemo(() => hasActiveLlmConfig(llmStore), [llmStore]);

  // 4 个原生 <dialog> 弹窗状态
  useEffect(() => {
    if (IS_DEMO_MODE) return;
    const sync = (e: StorageEvent) => {
      if (e.key === LLM_PROFILES_STORAGE_KEY) setLlmStore(loadLlmProfilesStore());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  const [sampleArea, setSampleArea] = useState<SelectionDraft>();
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
    IS_DEMO_MODE ? [] : loadCustomTemplates(),
  );
  const customTemplatesRef = useRef<TemplatePreset[]>(customTemplates);
  customTemplatesRef.current = customTemplates;
  const library = useMemo(
    () => [...builtinTemplates, ...customTemplates],
    [builtinTemplates, customTemplates],
  );

  const [activeTemplateId, setActiveTemplateId] = useState<string>(() => {
    if (IS_DEMO_MODE) return "";
    const snap = loadSessionSnapshot();
    if (snap?.active_template_id) return snap.active_template_id;
    return loadActiveTemplateId();
  });
  activeTemplateIdRef.current = activeTemplateId;
  const [templateLoading, setTemplateLoading] = useState(true);
  const [templateError, setTemplateError] = useState(false);
  const [customSchemas, setCustomSchemas] = useState<Record<string, SchemaField[]>>(() =>
    IS_DEMO_MODE ? {} : loadCustomSchemas(),
  );
  const [pendingSyncByTemplate, setPendingSyncByTemplate] = useState<Record<string, PendingTemplateSync>>({});
  const session = useResultSession(
    { docs, docsRef, setDocs, patch, activeId, replaceDocs },
    templateLoading,
    library,
    activeTemplateId,
    setActiveTemplateId,
    showToast,
    lang === "zh",
  );
  const v2 = IS_DEMO_MODE || !!session.caps?.features.results_v2;
  const [extraction, setExtraction] = useState<ExtractionRequest>();
  const extractionDoc = extraction && docs.find((d) => d.doc_id === extraction.docId);
  const [libraryReady, setLibraryReady] = useState(false);
  const librarySaved = useRef(customTemplates);
  useEffect(() => {
    if (!session.hydrated || libraryReady) return;
    if (IS_DEMO_MODE) {
      setLibraryReady(true);
      return;
    }
    try {
      const loaded = v2 ? loadTemplateLibrary(loadCustomTemplates()) : loadCustomTemplates();
      setCustomTemplates(loaded);
      librarySaved.current = loaded;
      setLibraryReady(true);
      if (!docsRef.current.length && v2) {
        const id = loadActiveTemplateId();
        if (loaded.some((t) => t.id === id)) setActiveTemplateId(id);
      }
    } catch {
      session.setProblem("CORRUPT_SNAPSHOT");
    }
  }, [session.hydrated, libraryReady, v2, docsRef, session.setProblem]);
  useEffect(() => {
    if (!libraryReady || librarySaved.current === customTemplates || IS_DEMO_MODE) return;
    try {
      if (v2) saveTemplateLibrary(customTemplates, loadCustomTemplates());
      else saveCustomTemplates(customTemplates);
      librarySaved.current = customTemplates;
    } catch {
      session.setProblem("SAVE_FAILED");
    }
  }, [customTemplates, libraryReady, v2, session.setProblem, session.saveAttempt]);
  const demoDocsCacheRef = useRef<Record<string, DocState[]>>({});
  const templates = useMemo(() => {
    // Preserve session-only examples while switching between demo documents.
    const sources = IS_DEMO_MODE ? [...docs, ...Object.values(demoDocsCacheRef.current).flat()] : docs;
    return workspaceTemplates(library, sources, customSchemas);
  }, [library, docs, customSchemas]);
  templatesRef.current = templates;

  const lastSavedSchemas = useRef(customSchemas);
  useEffect(() => {
    if (!libraryReady || IS_DEMO_MODE || lastSavedSchemas.current === customSchemas) return;
    try {
      saveCustomSchemas(customSchemas);
      lastSavedSchemas.current = customSchemas;
    } catch (e) {
      session.setProblem(
        e instanceof Error && e.message === "CORRUPT_SNAPSHOT" ? "CORRUPT_SNAPSHOT" : "SAVE_FAILED",
      );
    }
  }, [customSchemas, libraryReady, session.setProblem, session.saveAttempt]);

  useEffect(() => {
    if (IS_DEMO_MODE || !activeTemplateId || !libraryReady) return;
    saveActiveTemplateId(activeTemplateId);
  }, [activeTemplateId, libraryReady]);

  // 离线 Demo 数据包与各模板会话缓存（切换模板保留当次人工编辑）
  const demoBundleRef = useRef<DemoBundle | null>(null);
  const [demoPdfFiles, setDemoPdfFiles] = useState<Record<string, string> | undefined>(undefined);

  const loadTemplates = useCallback(() => {
    setTemplateLoading(true);
    setTemplateError(false);

    if (IS_DEMO_MODE) {
      let alive = true;
      Promise.all([loadDemoData(), loadDemoOrders()])
        .then(([mod, orders]) => {
          if (!alive) return;
          const bundle = orders.withOrders(mod.DEMO_BUNDLE);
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
            const seed = demoDocsCacheRef.current[nextId] ?? cloneDocs(bundle.docsByTemplate[nextId] ?? []);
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
          if (
            cur &&
            (validIds.has(cur) || docsRef.current.some((d) => isV2(d) && d.binding.template_id === cur))
          )
            return cur;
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
      if (isV2(doc)) return doc.binding.template_id ?? "";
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
  const activeSchema = useMemo(() => projectSchema(rawActiveSchema, lang), [rawActiveSchema, lang]);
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
  const chosenTemplate = useRef("");
  const documentWorkspace = { docs, docsRef, setDocs, patch, activeId, setActiveId };
  const imports = useDocumentImport({
    w: documentWorkspace,
    session,
    zh: lang === "zh",
    notify: showToast,
    selectTemplate: setActiveTemplateId,
  });
  const findRule = (id: string) => {
    const tpl = templatesRef.current.find((t) => t.id === id);
    if (!tpl) return;
    return {
      ...tpl,
      schema: getRawSchemaForTemplate(id),
      template_revision: tpl.template_revision ?? 1,
    };
  };
  const modelAccess: ModelAccess = {
    enabled: !!session.caps?.features.smart_v2,
    config: llmConfigured ? llmConfig : undefined,
    revision: llmStore.config_revision ?? 0,
    setup: () => setModelModalOpen(true),
  };
  const modelRef = useRef(modelAccess);
  modelRef.current = modelAccess;
  directRun.current = modelAccess.enabled
    ? (...args) =>
        directExtraction(session, documentWorkspace, lang, modelAccess, () => modelRef.current, ...args)
    : undefined;
  const batch = useApplyBatch({
    w: documentWorkspace,
    session,
    checked: imports.checked,
    rule: findRule,
    lang,
    model: modelAccess,
    notify: showToast,
  });
  const canApply =
    batch.enabled &&
    isV2(active) &&
    hasResult(active) &&
    active.template_snapshot &&
    !active.active_job_id &&
    (!!active.template_snapshot.regions.length || modelAccess.enabled);
  const applyOthers = canApply ? () => batch.open(currentRule(active), active.doc_id) : undefined;
  const tool = useSelection(active, IS_DEMO_MODE || !!session.caps?.features.selection);
  const jobs = useRecognitionJobs({
    w: documentWorkspace,
    session,
    zh: lang === "zh",
    notify: showToast,
    accepted: tool.accepted,
    classify: (d) => {
      // Do not replace the blank template while a first-page selection is in progress.
      if (tool.session?.doc_id === d.doc_id) return;
      const match = handleDetectTemplate(d.blocks, d.filename);
      const tpl = templates.find((t) => t.id === (match ?? activeTemplateId) && !isExtended(t));
      return tpl ? { ...tpl, schema: getRawSchemaForTemplate(tpl.id) } : undefined;
    },
    selected: (d, tpl) =>
      handleDocAutoClassified(
        d.doc_id,
        d.filename,
        tpl.id,
        docs.filter((item) => item.import_batch_id === d.import_batch_id).length,
        true,
      ),
  });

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

  const issueFocus = useCallback(
    (
      docId: string,
      fieldKey: string,
      citationIndex = 0,
      fromBbox = false,
      row_id: string | null = null,
      original = false,
    ) => {
      focusSeqRef.current += 1;
      setActiveFieldKey(fieldKey);
      setFocusRequest({
        docId,
        key: fieldKey,
        citationIndex,
        token: focusSeqRef.current,
        fromBbox,
        row_id,
        original,
      });
    },
    [],
  );

  function commitSelection(p: SelectionDraft, options: PickOptions) {
    const live = docsRef.current.find((item) => item.doc_id === p.doc_id);
    if (!isV2(live) || live !== active) throw new Error("REVISION_CONFLICT");
    const { next, undo, saved, target } = pickTransaction(live, p, options);
    patch(live.doc_id, (d) => attachResult(d, next, undo));
    if (saved) setCustomTemplates((list) => [...list, saved]);
    if (next.binding.template_id) setActiveTemplateId(next.binding.template_id);
    tool.finish(target);
    setFilterWarningsOnly(false);
    setViewMode("form");
    issueFocus(next.doc_id, target.key, 0, false, target.row_id);
    showToast(lang === "zh" ? "已填入，原文位置已保留" : "Filled with source location");
  }

  async function importTable(
    p: SelectionDraft,
    preview: Snapshot,
    trial: Trial | null,
    signal: AbortSignal,
    name?: string,
  ) {
    const live = docsRef.current.find((item) => item.doc_id === p.doc_id);
    if (!isV2(live) || live.doc_id !== active?.doc_id || !preview.template_snapshot)
      throw new Error("REVISION_CONFLICT");
    checkPick(live, p);
    const { next, undo } = commitChange(live, preview);
    if (IS_DEMO_MODE) {
      if (signal.aborted) return;
      patch(live.doc_id, (d) => attachResult(d, next, undo));
    } else {
      if (!trial) throw new Error("CANDIDATE_EXPIRED");
      await session.commitAtomic(live, next, { undo, job: { ...trial.job, status: "applied" }, signal });
    }
    const t = preview.template_snapshot;
    if (name) setCustomTemplates((list) => [...list, sampleTemplate(t, name)]);
    if (next.binding.template_id) setActiveTemplateId(next.binding.template_id);
    tool.finish(next.rows.length ? { key: t.row_schema[0].key, row_id: next.rows[0].row_id } : null);
    setFilterWarningsOnly(false);
    setViewMode("form");
    if (next.rows.length) issueFocus(next.doc_id, t.row_schema[0].key, 0, false, next.rows[0].row_id);
    showToast(
      lang === "zh" ? "已导入 " + next.rows.length + " 行" : "Imported " + enCount(next.rows.length, "row"),
    );
  }

  // 右侧字段选择 -> 左侧居中高亮
  const handleSelectFieldFromForm = useCallback(
    (fieldKey: string, citationIndex = 0, original = false) => {
      if (!active) {
        setActiveFieldKey(fieldKey);
        return;
      }
      issueFocus(active.doc_id, fieldKey, citationIndex, false, null, original);
    },
    [active, issueFocus],
  );

  // 左侧 PDF 高亮框点击 -> 右侧同步定位字段 / 汇总表单元格
  const handleSelectFieldFromPdf = useCallback(
    (fieldKey: string, fromBbox: boolean, row_id: string | null, index: number, original = false) => {
      if (!active) return;
      issueFocus(active.doc_id, fieldKey, index, fromBbox, row_id, original);
      if (tool.session?.preview || (isV2(active) && active.structure !== "single")) return;
      if (fromBbox) {
        if (viewMode === "form" && filterWarningsOnly && !isFieldNeedsReview(active.fields[fieldKey])) {
          setFilterWarningsOnly(false);
        }
        const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
        requestAnimationFrame(() => {
          if (viewMode === "form") {
            const card = document.querySelector<HTMLElement>(
              `.field-card[data-key="${CSS.escape(fieldKey)}"]`,
            );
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
    [active, issueFocus, viewMode, filterWarningsOnly, tool.session?.preview],
  );

  // 汇总表单击单元格 / 切换文档（跨模板时自动同步顶栏模板）
  const handleSelectDocCell = useCallback(
    (docId: string, fieldKey?: string, row_id: string | null = null, index = 0, original = false) => {
      const target = docs.find((d) => d.doc_id === docId);
      const targetTplId = resolveDocTemplateId(target);
      if (!IS_DEMO_MODE && targetTplId && targetTplId !== activeTemplateId) {
        setActiveTemplateId(targetTplId);
        setFilterWarningsOnly(false);
      }
      const targetSchema = getSchemaForTemplate(targetTplId);
      setActiveId(docId);
      if (fieldKey) {
        issueFocus(docId, fieldKey, index, false, row_id, original);
      } else {
        const key =
          (activeFieldKey && targetSchema.some((s) => s.key === activeFieldKey) ? activeFieldKey : null) ??
          targetSchema.find((s) => isFieldNeedsReview(target?.fields[s.key]))?.key ??
          targetSchema[0]?.key;
        if (key) issueFocus(docId, key, 0, false);
      }
    },
    [
      setActiveId,
      docs,
      activeFieldKey,
      activeTemplateId,
      resolveDocTemplateId,
      getSchemaForTemplate,
      issueFocus,
    ],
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
      chosenTemplate.current = nextId;
      if (nextId === activeTemplateId) return;
      if (IS_DEMO_MODE && demoBundleRef.current) {
        if (activeTemplateId) {
          demoDocsCacheRef.current[activeTemplateId] = docs;
        }
        const nextDocs =
          demoDocsCacheRef.current[nextId] ?? cloneDocs(demoBundleRef.current.docsByTemplate[nextId] ?? []);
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
      if (isV2(target)) {
        if (hasResult(target)) {
          if (tpl.default_method === "fixed" || modelAccess.enabled) {
            setExtraction({ docId, preset: { ...tpl, schema: getRawSchemaForTemplate(tpl.id) } });
            return;
          }
          showToast(
            lang === "zh"
              ? "已保留原结果。请先预览新模板的提取结果。"
              : "Original results kept. Preview the replacement first.",
          );
          return;
        }
        const template = templateDefinition({ ...tpl, schema: getRawSchemaForTemplate(tpl.id) });
        if (
          !session.change(docId, {
            type: "bind",
            template,
            binding: {
              template_id: tpl.id,
              template_revision: tpl.template_revision ?? 1,
              origin: "explicit",
            },
          })
        )
          return;
      }
      const hadFields = !isV2(target) && setDocTemplate(docId, nextTplId);
      if (docId === activeId || !activeId) {
        setActiveId(docId);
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
    [
      docs,
      templates,
      setDocTemplate,
      activeId,
      lang,
      showToast,
      t,
      getRawSchemaForTemplate,
      session.change,
      modelAccess.enabled,
    ],
  );

  // 删除文档：若删除当前选中项且相邻文档属其他模板，同步顶栏模板
  const handleRemoveDoc = useCallback(
    async (docId: string) => {
      const target = docsRef.current.find((d) => d.doc_id === docId);
      if (isV2(target) && !IS_DEMO_MODE) {
        if (
          hasResult(target) &&
          !window.confirm(
            lang === "zh" ? "删除此文档及其校对结果？" : "Delete this document and its reviewed results?",
          )
        )
          return;
        try {
          if (target.kind) await deleteV2(docId, target.base_revision);
          else await deleteDocument(docId);
          jobs.forget(target);
          await session.erase(target);
        } catch {
          showToast(
            lang === "zh"
              ? "删除未完成，已保留校对副本。"
              : "Deletion was incomplete. The review copy was kept.",
          );
          return;
        }
      }
      if (!IS_DEMO_MODE && docId === activeId) {
        const idx = docs.findIndex((d) => d.doc_id === docId);
        const remaining = docs.filter((d) => d.doc_id !== docId);
        const nextDoc = remaining[Math.min(idx, remaining.length - 1)];
        if (nextDoc?.template_id && templates.some((tpl) => tpl.id === nextDoc.template_id)) {
          setActiveTemplateId(nextDoc.template_id);
        }
      }
      imports.forget(docId);
      removeDoc(docId, isV2(target));
    },
    [
      activeId,
      docs,
      templates,
      removeDoc,
      session.erase,
      lang,
      showToast,
      docsRef,
      jobs.forget,
      imports.forget,
    ],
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
      const hasExtractedDocs = tplDocsForCheck.some((d) => hasResult(d) && !d.doc_id.startsWith("local_"));

      setPendingSyncByTemplate((prev) => {
        const existing = prev[tplId];
        if (!hasExtractedDocs) {
          if (!existing) return prev;
          const next = { ...prev };
          delete next[tplId];
          return next;
        }
        const mergedAdded = Array.from(new Set([...(existing?.addedKeys ?? []), ...addedKeys])).filter((k) =>
          nextKeySet.has(k),
        );
        const addedSet = new Set(mergedAdded);
        const mergedChanged = Array.from(new Set([...(existing?.changedKeys ?? []), ...changedKeys])).filter(
          (k) => nextKeySet.has(k) && !addedSet.has(k),
        );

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

  const syncDefinition = useCallback(
    (tpl: TemplatePreset) => {
      const next = templateDefinition(tpl);
      const frozen = uid("session");
      setDocs((items) =>
        items.map((d) => (isV2(d) && d.template_id === tpl.id ? updateDefinition(d, next, frozen) : d)),
      );
      const id = docsRef.current.find((d) => d.doc_id === activeId)?.template_id;
      if (id === frozen) {
        setActiveTemplateId(frozen);
        showToast(
          lang === "zh"
            ? "旧字段及结果已保留在会话快照中。"
            : "The previous fields and results were preserved in a session copy.",
        );
      }
    },
    [setDocs, docsRef, activeId, showToast, lang],
  );
  const applyTemplate = useCallback(
    (tpl: TemplatePreset) => {
      if (!tpl.row_schema?.length)
        recordTemplateSchemaDiff(tpl.id, getRawSchemaForTemplate(tpl.id), tpl.schema);
      syncDefinition(tpl);
      setCustomTemplates((items) => items.map((t) => (t.id === tpl.id ? { ...t, ...tpl } : t)));
    },
    [syncDefinition, getRawSchemaForTemplate, recordTemplateSchemaDiff],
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
        const definition = templatesRef.current.find((t) => t.id === tplId);
        if (definition) syncDefinition({ ...definition, schema: nextSchema });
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
          prev.map((tpl) => (customUpdates[tpl.id] ? { ...tpl, schema: customUpdates[tpl.id] } : tpl)),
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
    [activeTemplate, getRawSchemaForTemplate, recordTemplateSchemaDiff, showToast, t, syncDefinition],
  );

  const handleResetSchema = useCallback(
    (templateId: string) => {
      if (!templateId) return;
      const builtinTpl = templatesRef.current.find((tpl) => tpl.id === templateId && tpl.builtin !== false);
      if (builtinTpl) {
        const prevRaw = getRawSchemaForTemplate(templateId);
        recordTemplateSchemaDiff(templateId, prevRaw, builtinTpl.schema);
        syncDefinition(builtinTpl);
      }
      setCustomSchemas((prev) => {
        if (!(templateId in prev)) return prev;
        const next = { ...prev };
        delete next[templateId];
        return next;
      });
      showToast(t("schema.resetDone"));
    },
    [getRawSchemaForTemplate, recordTemplateSchemaDiff, showToast, t, syncDefinition],
  );

  // 新建 / AI 存为新模板 / 导入自定义模板
  const handleCreateCustomTemplate = useCallback(
    (newTpl: TemplatePreset, sampleDocId?: string | null) => {
      if (!v2 && isExtended(newTpl)) {
        showToast(lang === "zh" ? "请先升级本地服务。" : "Update the local server first.");
        return;
      }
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

      if (v2 && sampleDocId && docsRef.current.some((d) => d.doc_id === sampleDocId)) {
        // Saving a draft has no side effect on its sample. Binding happens with the reviewed extraction.
        return;
      }
      let boundSampleDocId: string | null = null;
      if (sampleDocId && !v2) {
        const sampleDoc = docsRef.current.find((d) => d.doc_id === sampleDocId);
        if (sampleDoc && sampleDoc.status === "parsed" && !hasResult(sampleDoc)) {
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
    [replaceDocs, setDocTemplate, setActiveId, v2, lang, showToast, docsRef],
  );

  // 重命名自定义模板
  const handleRenameCustomTemplate = useCallback(
    (templateId: string, nextName: string) => {
      const trimmed = nextName.trim();
      if (!trimmed) return;
      const tpl = templatesRef.current.find((item) => item.id === templateId);
      if (!tpl) return;
      const target = { ...tpl, template_revision: (tpl.template_revision ?? 1) + 1 };
      if (langRef.current === "en") {
        if (tpl.name === tpl.name_en || /^自定义模板(\s+\d+)?$/.test(tpl.name.trim())) target.name = trimmed;
        target.name_en = trimmed;
      } else {
        if (tpl.name_en === tpl.name || /^Custom Template(\s+\d+)?$/i.test(tpl.name_en.trim()))
          target.name_en = trimmed;
        target.name = trimmed;
      }
      if (v2 && hasDefinition(target)) syncDefinition(target);
      setCustomTemplates((prev) => prev.map((t) => (t.id === templateId ? target : t)));
      showToast(t("schema.tpl.renamedToast", { name: trimmed }));
    },
    [showToast, t, v2, syncDefinition],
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

      if (v2 && !IS_DEMO_MODE) setDocs((items) => freezeBindings(items, templateId));
      setCustomTemplates((prev) => prev.filter((tpl) => tpl.id !== templateId));
      setPendingSyncByTemplate((prev) => {
        if (!(templateId in prev)) return prev;
        const next = { ...prev };
        delete next[templateId];
        return next;
      });
      delete demoDocsCacheRef.current[templateId];

      const reassignedCount = !IS_DEMO_MODE && fallbackId ? reassignDocsTemplate(templateId, fallbackId) : 0;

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
    [reassignDocsTemplate, replaceDocs, setActiveId, showToast, t, v2, setDocs],
  );

  // 保存某个供应商槽位配置并立即设为当前启用
  const handleSaveModelProfile = useCallback(
    (provider: LLMProviderId, next: LLMConfig) => {
      const updated: LLMProfilesStore = {
        version: 1,
        config_revision: nextConfigRevision(llmStore, provider, next),
        active_provider: provider,
        profiles: { ...llmStore.profiles, [provider]: next },
      };
      try {
        saveLlmProfilesStore(updated);
      } catch {
        return false;
      }
      setLlmStore(updated);
      showToast(t("model.saved", { label: `${inferProviderLabel(next.base_url)} · ${next.model}` }));
      return true;
    },
    [llmStore, showToast, t],
  );

  // 点击已配好的 Tab 立即切换当前启用模型
  const handleSwitchModelProvider = useCallback(
    (provider: LLMProviderId) => {
      const targetCfg = llmStore.profiles[provider];
      if (!targetCfg || !isProfileConfigured(provider, targetCfg)) return false;
      const updated: LLMProfilesStore = {
        ...llmStore,
        config_revision: nextConfigRevision(llmStore, provider, targetCfg),
        active_provider: provider,
      };
      try {
        saveLlmProfilesStore(updated);
      } catch {
        return false;
      }
      setLlmStore(updated);
      showToast(
        t("model.switched", { label: `${inferProviderLabel(targetCfg.base_url)} · ${targetCfg.model}` }),
      );
      return true;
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
      if (!session.hydrated) {
        showToast(lang === "zh" ? "正在恢复文档，请稍后再试。" : "Restoring documents. Try again shortly.");
        return;
      }
      if (imports.enabled) {
        const tpl = templates.find((t) => t.id === defaultTplId);
        const explicit = sidebarFilter !== "all" || chosenTemplate.current === defaultTplId;
        imports.add(
          Array.from(list),
          tpl ? { ...tpl, schema: getRawSchemaForTemplate(tpl.id) } : undefined,
          explicit,
        );
      } else addFiles(list, defaultTplId);
    },
    [
      addFiles,
      sidebarFilter,
      templates,
      activeTemplateId,
      showToast,
      t,
      imports.add,
      imports.enabled,
      session.hydrated,
      lang,
      getRawSchemaForTemplate,
    ],
  );
  useImagePaste(imports.enabled, handleAddFiles, lang === "zh", showToast);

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
    if (
      batch.enabled &&
      activeTemplate &&
      (activeTemplate.default_method === "fixed" ||
        (modelAccess.enabled && (!!activeTemplate.row_schema?.length || !!activeTemplate.regions?.length)))
    ) {
      const sample = docs.find(
        (d) => d.binding?.template_id === activeTemplate.id && d.binding.origin === "sample" && hasResult(d),
      );
      const preset = findRule(activeTemplate.id);
      if (preset) batch.open(preset, sample?.doc_id ?? null);
      return;
    }
    if (!ensureLlmConfigured()) return;
    const ids = directQueue(docs, imports.checked, modelAccess.enabled);
    const queued = enqueueExtract(
      ids,
      (d) => getSchemaForTemplate(resolveDocTemplateId(d)),
      llmConfig,
      (d) => resolveDocTemplateId(d),
      (d) => getRawSchemaForTemplate(resolveDocTemplateId(d)),
    );
    if (queued === 0) showToast(t("toast.noParsedDocs"));
  }, [
    docs,
    enqueueExtract,
    getSchemaForTemplate,
    getRawSchemaForTemplate,
    resolveDocTemplateId,
    llmConfig,
    ensureLlmConfigured,
    showToast,
    t,
    batch,
    activeTemplate,
    findRule,
    imports.checked,
    modelAccess.enabled,
  ]);

  const handleExtractDoc = useCallback(
    (docId: string) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      const target = docs.find((d) => d.doc_id === docId);
      if (
        isV2(target) &&
        target.template_snapshot &&
        (target.template_snapshot.default_method === "fixed" ||
          !!target.template_snapshot.regions.length ||
          target.structure !== "single" ||
          target.sourceStatus === "partial" ||
          Object.values(target.fields).some(isProtected) ||
          target.verified)
      ) {
        setExtraction({ docId });
        return;
      }
      if (!ensureLlmConfigured()) return;
      const tplId = resolveDocTemplateId(target);
      enqueueExtract([docId], getSchemaForTemplate(tplId), llmConfig, tplId, getRawSchemaForTemplate(tplId));
    },
    [
      docs,
      enqueueExtract,
      getSchemaForTemplate,
      getRawSchemaForTemplate,
      resolveDocTemplateId,
      llmConfig,
      ensureLlmConfigured,
      showToast,
      t,
    ],
  );

  const handleExtractFields = useCallback(
    (docId: string, fields: SchemaField[]) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      if (fields.length === 0) return;
      const target = docs.find((d) => d.doc_id === docId);
      if (
        target?.template_snapshot &&
        (target.template_snapshot.default_method === "fixed" ||
          !!target.template_snapshot.regions.length ||
          target.structure !== "single" ||
          target.sourceStatus === "partial" ||
          fields.some((f) => isProtected(target.fields[f.key])))
      ) {
        setExtraction({
          docId,
          targets: fields.map((f) => ({ key: f.key, scope: "document", row_id: null })),
        });
        return;
      }
      if (!ensureLlmConfigured()) return;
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
    [
      docs,
      resolveDocTemplateId,
      getRawSchemaForTemplate,
      extractFields,
      llmConfig,
      ensureLlmConfigured,
      showToast,
      t,
      err,
    ],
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
        const tpl = templatesRef.current.find((t) => t.id === tplId);
        if (tpl) syncDefinition({ ...tpl, schema: nextRawSchema });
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

      if (isV2(targetDoc) && docsRef.current.find((d) => d.doc_id === docId)?.template_id !== tplId) {
        // A type-changing edit may have frozen existing results in a session template.
        const next = templatesRef.current.find((t) => t.id === tplId);
        if (next) setExtraction({ docId, preset: { ...next, schema: nextRawSchema } });
        return;
      }
      if (
        targetDoc.template_snapshot &&
        (targetDoc.template_snapshot.default_method === "fixed" ||
          targetDoc.template_snapshot.regions.length ||
          targetDoc.sourceStatus === "partial" ||
          isProtected(targetDoc.fields[fieldKey]))
      ) {
        if (fingerprintChanged) recordTemplateSchemaDiff(tplId, prevRaw, nextRawSchema);
        setExtraction({ docId, targets: [{ key: fieldKey, scope: "document", row_id: null }] });
        return;
      }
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
            hasResult(d) &&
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
            const mergedChanged = Array.from(new Set([...(existing?.changedKeys ?? []), fieldKey])).filter(
              (k) => nextKeySet.has(k) && !addedSet.has(k),
            );

            const keepInline =
              !existing ||
              (existing.source === "inline" && existing.excludeDocId === docId && mergedAdded.length === 0);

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
      if (imports.enabled && docId.startsWith("local_")) {
        imports.retry(docId);
        return;
      }
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      const target = docs.find((d) => d.doc_id === docId);
      if (
        isV2(target) &&
        target.template_snapshot &&
        (target.template_snapshot.default_method === "fixed" ||
          !!target.template_snapshot.regions.length ||
          target.structure !== "single" ||
          target.sourceStatus === "partial" ||
          Object.values(target.fields).some(isProtected) ||
          target.verified)
      ) {
        setExtraction({ docId });
        return;
      }
      if (!ensureLlmConfigured()) return;
      const tplId = resolveDocTemplateId(target);
      retry(docId, getSchemaForTemplate(tplId), llmConfig, tplId, getRawSchemaForTemplate(tplId));
    },
    [
      docs,
      retry,
      imports.enabled,
      imports.retry,
      getSchemaForTemplate,
      getRawSchemaForTemplate,
      resolveDocTemplateId,
      llmConfig,
      ensureLlmConfigured,
      showToast,
      t,
    ],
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
        hasResult(d) &&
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

  // v0.2 keeps its one-click path. A local region, a partial source or a forced
  // replacement needs a preview before the first write, even for single records.
  const previewColumns = (targets: DocState[], fields: SchemaField[], mode: SyncMode) => {
    const keys = fields.map((f) => f.key);
    const hasV2 = targets.some(isV2);
    if (
      batch.enabled &&
      hasV2 &&
      (mode === "force" || targets.some((d) => !supportsDirect(d, modelAccess.enabled)))
    ) {
      let eligible;
      try {
        eligible = syncGroup(targets, keys, mode);
      } catch {
        showToast(
          lang === "zh"
            ? "选中的文档使用了不同模板版本，请分开勾选补提。"
            : "Select one template version at a time to update fields.",
        );
        return true;
      }
      const first = eligible[0];
      if (!eligible.length) {
        showToast(t("toast.columnNoEligible"));
        return true;
      }
      batch.open(
        currentRule(first),
        null,
        new Set(eligible.map((d) => d.doc_id)),
        false,
        first.template_snapshot?.default_method,
        keys,
        mode,
      );
      return true;
    }
    if (!ensureLlmConfigured()) return true;
    if (mode !== "force") return false;
    const n = targets.reduce((sum, d) => sum + keys.filter((key) => isProtected(d.fields[key])).length, 0);
    const labels = fields.map((f) => f.label).join(lang === "zh" ? "、" : ", ");
    return !window.confirm(
      lang === "zh"
        ? "将覆盖 " + targets.length + " 份文档中的「" + labels + "」，涉及 " + n + " 个受保护值。继续？"
        : "Overwrite " +
            labels +
            " in " +
            targets.length +
            " documents, including " +
            n +
            " protected cells?",
    );
  };

  const handleBatchSyncSchema = useCallback(
    (scope: "all" | "current", overwriteEdited: boolean) => {
      if (!activePendingSyncInfo || !activeTemplate) return;
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        setLocalModalOpen(true);
        return;
      }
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
          : activePendingSyncInfo.affectedDocs.filter(
              (d) => !imports.checked.size || imports.checked.has(d.doc_id),
            );

      if (targetDocs.length === 0) {
        showToast(t("toast.noParsedDocs"));
        return;
      }

      if (previewColumns(targetDocs, targetProjected, overwriteEdited ? "force" : "pending")) return;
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
      previewColumns,
      imports.checked,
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
      const projectedField = activeSchema.find((f) => f.key === fieldKey);
      const rawField = rawActiveSchema.find((f) => f.key === fieldKey);
      if (!projectedField || !rawField) return;

      const extractableDocs = templateDocs.filter(
        (d) =>
          (!imports.checked.size || imports.checked.has(d.doc_id)) &&
          !d.active_job_id &&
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
          if (isProtected(existing)) return false;
          if (existing.state === "pending") return true;
          return isFieldStale(existing, rawField) && !isProtected(existing);
        });
      } else if (mode === "skip_edited") {
        targetDocs = extractableDocs.filter((d) => !isProtected(d.fields[fieldKey]));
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

      if (
        previewColumns(
          targetDocs,
          [projectedField],
          mode === "force" ? "force" : mode === "skip_edited" ? "refresh" : "pending",
        )
      )
        return;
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
      imports.checked,
      previewColumns,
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
      if (isV2(docsRef.current.find((d) => d.doc_id === docId))) {
        if (!session.change(docId, { type: "confirm", row_id: null, key: fieldKey })) return;
      } else confirmField(docId, fieldKey);
      showToast(t("toast.confirmed"));
    },
    [confirmField, showToast, t, docsRef, session.change],
  );

  const handleRestoreField = useCallback(
    (docId: string, fieldKey: string) => {
      if (isV2(docsRef.current.find((d) => d.doc_id === docId))) {
        if (!session.change(docId, { type: "restore", row_id: null, key: fieldKey })) return;
      } else restoreField(docId, fieldKey);
      showToast(t("toast.restored"));
    },
    [restoreField, showToast, t, docsRef, session.change],
  );

  const verify = useCallback(
    (d: DocState, verified: boolean) => {
      d = docsRef.current.find((item) => item.doc_id === d.doc_id) ?? d;
      if (!isV2(d)) {
        setVerified(d.doc_id, verified);
        return true;
      }
      if (verified && (!hasResult(d) || blockers(d).length)) {
        showToast(
          lang === "zh"
            ? "请先完成提取，解决结构冲突和遗漏范围。"
            : "Resolve conflicts and missing ranges before approval.",
        );
        return false;
      }
      const count = reviewCount(d);
      if (
        verified &&
        count &&
        !window.confirm(
          lang === "zh"
            ? "确认已检查这 " + count + " 项，并将文档标为已核对？确认仅适用于当前值和依据。"
            : "Confirm " +
                enCount(count, "review item") +
                " and approve this document? Confirmation applies only to the current values and sources.",
        )
      )
        return false;
      return session.change(d.doc_id, { type: "verify", verified, acceptReviews: true });
    },
    [setVerified, showToast, lang, session.change],
  );
  const handleToggleVerified = useCallback(() => {
    if (!active) return;
    const nextVal = !active.verified;
    if (!verify(active, nextVal)) return;
    showToast(nextVal ? t("toast.verified", { name: active.filename }) : t("toast.unverified"));
  }, [active, verify, showToast, t]);

  const handleApproveAndNext = useCallback(() => {
    if (!active) return;
    if (!verify(active, true)) return;
    const sameIdx = templateDocs.findIndex((d) => d.doc_id === active.doc_id);
    const nextInSameTpl =
      templateDocs.find((d, i) => i > sameIdx && !d.verified) ??
      templateDocs.find((d) => d.doc_id !== active.doc_id && !d.verified);
    const nextUnverified = nextInSameTpl ?? docs.find((d) => d.doc_id !== active.doc_id && !d.verified);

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
  }, [
    active,
    verify,
    templateDocs,
    docs,
    resolveDocTemplateId,
    activeTemplateId,
    getSchemaForTemplate,
    setActiveId,
    issueFocus,
    showToast,
    t,
  ]);

  const handleJumpNextWarning = useCallback(() => {
    if (!active) return;
    if (isV2(active)) {
      const next = nextReview(docsRef.current.filter(isV2), {
        doc_id: active.doc_id,
        key: activeFieldKey ?? "",
        row_id: focusRequest?.docId === active.doc_id ? focusRequest.row_id : null,
      });
      if (next) handleSelectDocCell(next.doc_id, next.key, next.row_id);
      else showToast(lang === "zh" ? "没有待复核的单元格" : "No cells need review");
      return;
    }
    const warnKeys = activeSchema.map((s) => s.key).filter((k) => isFieldNeedsReview(active.fields[k]));
    if (warnKeys.length > 0) {
      const curIdx = activeFieldKey ? warnKeys.indexOf(activeFieldKey) : -1;
      const nextKey = warnKeys[(curIdx + 1) % warnKeys.length];
      issueFocus(active.doc_id, nextKey, 0, false);
      requestAnimationFrame(() => {
        const inp = document.querySelector<HTMLInputElement>(
          `.field-card[data-key="${CSS.escape(nextKey)}"] input`,
        );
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
  }, [
    active,
    activeSchema,
    activeFieldKey,
    issueFocus,
    templateDocs,
    docs,
    resolveDocTemplateId,
    activeTemplateId,
    getSchemaForTemplate,
    setActiveId,
    showToast,
    t,
    lang,
    focusRequest,
    handleSelectDocCell,
  ]);

  const handleUpdateField = useCallback(
    (docId: string, fieldKey: string, rawText: string, type: FieldType) => {
      if (isV2(docsRef.current.find((d) => d.doc_id === docId))) {
        session.change(docId, {
          type: "edit",
          key: fieldKey,
          row_id: null,
          value: parseFieldInput(rawText, type),
        });
      } else updateFieldValue(docId, fieldKey, rawText, type);
    },
    [updateFieldValue, docsRef, session.change],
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
      if (tool.session) return;
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "z" &&
        !e.shiftKey &&
        isV2(active) &&
        active.undoEntry &&
        !document.activeElement?.closest("input,select,textarea,[contenteditable=true]")
      ) {
        e.preventDefault();
        session.undo(active.doc_id);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (document.activeElement?.closest(".field-tune-box")) return;
        e.preventDefault();
        handleApproveAndNext();
        return;
      }
      if (isV2(active) && active.structure !== "single") return;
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
          e.key === "ArrowDown" ? (idx + 1) % keys.length : (idx - 1 + keys.length) % keys.length;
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
  }, [
    compact,
    queueOpen,
    tool.session,
    session.undo,
    handleApproveAndNext,
    viewMode,
    active,
    filterWarningsOnly,
    activeSchema,
    activeFieldKey,
    issueFocus,
  ]);

  const receiveFiles = useEffectEvent((files: File[]) => {
    if (files.length) handleAddFiles(files);
    else
      showToast(
        lang === "zh"
          ? "浏览器未提供文件，请使用「导入文档」选择原件。"
          : "The browser supplied no files. Select the originals with Import documents.",
      );
  });
  useEffect(() => bindFileDrop(window, receiveFiles, setDraggingFiles), []);

  return (
    <div className="app-shell">
      <div className="workspace-head">
        <TopBar
          templates={templates}
          activeTemplateId={activeTemplate?.id ?? activeTemplateId}
          activeFieldCount={activeSchema.length + (activeTemplate?.row_schema?.length ?? 0)}
          isSchemaCustomized={isSchemaCustomized}
          templateLoading={templateLoading}
          templateError={templateError}
          llmConfig={llmConfig}
          llmConfigured={llmConfigured}
          canExport={templateDocs.some(canExport)}
          onSelectTemplate={handleSelectTemplate}
          onRetryTemplates={loadTemplates}
          onOpenModelModal={() => (IS_DEMO_MODE ? setLocalModalOpen(true) : setModelModalOpen(true))}
          onOpenSchemaModal={() => setSchemaModalOpen(true)}
          onOpenExportModal={() => setExportModalOpen(true)}
          onOpenLocalModal={() => setLocalModalOpen(true)}
        />
        <RecoveryNotice session={session} docs={docs.filter(isV2)} />
        {session.hydrated && libraryReady && (
          <RequestRecovery
            configRevision={modelAccess.revision}
            docs={docs}
            session={session}
            rule={findRule}
            refresh={batch.refreshHistory}
          />
        )}
      </div>
      <input
        type="file"
        accept={
          imports.enabled
            ? imageAccept +
              (session.caps?.formats.some((f) => ["heif", "heic"].includes(f)) ? ",.heif,.heic" : "")
            : ".pdf,application/pdf"
        }
        multiple
        hidden
        ref={fileInput}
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
          <button
            className="queue-backdrop"
            aria-label={t("side.collapse")}
            onClick={() => setQueueOpen(false)}
          />
        )}
        <Sidebar
          imports={imports}
          docs={docs}
          activeId={activeId}
          templates={templates}
          activeTemplateId={activeTemplateId}
          filterTemplateId={sidebarFilter}
          collapsed={sidebarHidden}
          batch={batch}
          canExtract={hasDefinition(activeTemplate)}
          extractProgress={extractProgress}
          onToggle={() => (compact ? setQueueOpen(false) : setCollapsed(true))}
          onSelect={(id) => {
            handleSelectSidebarDoc(id);
            setQueueOpen(false);
          }}
          onChangeFilter={handleChangeSidebarFilter}
          onSelectDemoTemplate={(id) => {
            handleSelectTemplate(id);
            setQueueOpen(false);
          }}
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
            tool={tool}
            jobs={jobs}
            doc={active && tool.session?.preview ? attachResult(active, tool.session.preview) : active}
            schema={activeSchema}
            sidebarCollapsed={sidebarHidden}
            onImport={openImport}
            onExpandSidebar={() => (compact ? setQueueOpen(true) : setCollapsed(false))}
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

          {isV2(active) && tool.session ? (
            <RegionEditor
              onDesign={
                modelAccess.enabled
                  ? (p) => {
                      setSampleArea(p);
                      setSchemaModalOpen(true);
                    }
                  : undefined
              }
              doc={active}
              tool={tool}
              jobs={jobs}
              onCommit={commitSelection}
              session={session}
              focus={focusRequest}
              onSelect={handleSelectDocCell}
              onImport={importTable}
            />
          ) : isV2(active) && !active.template_snapshot ? (
            <aside className="data-pane unbound-panel">
              <div className="pane-header">
                <span className="pane-title">{lang === "zh" ? "字段校对" : "Review fields"}</span>
              </div>
              <div className="unbound-body">
                <h2>{lang === "zh" ? "框出要提取的内容" : "Select what to extract"}</h2>
                <p>
                  {tool.ready
                    ? lang === "zh"
                      ? "在原文上框选文字，可直接填入字段。"
                      : "Draw a box over text to fill a field."
                    : active.active_job_id
                      ? lang === "zh"
                        ? "本地识别中，原文可用后即可框选。"
                        : "Reading locally. Select text when it is ready."
                      : lang === "zh"
                        ? "可从原文工具栏识别文字，或选择已有模板。"
                        : "Read text from the toolbar or choose a template."}
                </p>
                {tool.ready && (
                  <button className="btn btn-primary begin-pick" onClick={() => tool.open()}>
                    {lang === "zh" ? "开始框选" : "Select area"}
                  </button>
                )}
                <select
                  className="select-control"
                  aria-label={lang === "zh" ? "为此文档选择模板" : "Choose a template for this document"}
                  value=""
                  onChange={(e) => handleChangeDocTemplate(active.doc_id, e.target.value)}
                >
                  <option value="" disabled>
                    {lang === "zh" ? "选择已有模板" : "Select a template"}
                  </option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {lang === "zh" ? t.name : t.name_en}
                    </option>
                  ))}
                </select>
                <button className="btn btn-sm" onClick={() => setSchemaModalOpen(true)}>
                  {lang === "zh" ? "模板与字段" : "Templates and fields"}
                </button>
              </div>
            </aside>
          ) : isV2(active) && active.structure !== "single" ? (
            <RecordTable
              onTune={
                !IS_DEMO_MODE && modelAccess.enabled
                  ? (target, desc) => {
                      applyTemplate(changedRule(active, target, desc, lang));
                      setExtraction({ docId: active.doc_id, targets: [target], method: "smart" });
                    }
                  : undefined
              }
              onSync={
                canApply
                  ? (keys) =>
                      batch.open(
                        currentRule(active),
                        null,
                        undefined,
                        false,
                        active.template_snapshot?.default_method,
                        keys,
                      )
                  : undefined
              }
              onApply={applyOthers}
              doc={active}
              docs={templateDocs.filter(isV2)}
              change={session.change}
              onUndo={session.undo}
              onReview={handleJumpNextWarning}
              onRedraw={tool.ready ? () => tool.open() : undefined}
              onExtract={
                !IS_DEMO_MODE &&
                session.caps?.features.tables &&
                (active.template_snapshot?.default_method === "fixed" || modelAccess.enabled)
                  ? (targets) => setExtraction({ docId: active.doc_id, targets })
                  : undefined
              }
              onVerify={handleToggleVerified}
              onNext={handleApproveAndNext}
              onExport={() => setExportModalOpen(true)}
              focus={focusRequest}
              onPick={tool.ready ? tool.open : undefined}
              onSelect={handleSelectDocCell}
            />
          ) : (
            <DataPane
              onApply={applyOthers}
              onPick={tool.ready ? (key) => tool.open({ key, row_id: null }) : undefined}
              onUndo={isV2(active) && active.undoEntry ? () => session.undo(active.doc_id) : undefined}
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
              extractingFieldKeys={
                active ? (extractingFields[active.doc_id] ?? EMPTY_EXTRACTING_KEYS) : EMPTY_EXTRACTING_KEYS
              }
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
          )}
        </div>
        {draggingFiles && (
          <div className="drop-overlay">
            {imports.enabled
              ? lang === "zh"
                ? "松开鼠标，导入文档"
                : "Drop to import documents"
              : t("drop.hint")}
          </div>
        )}
      </main>
      <SchemaModal
        v2={v2}
        onApplyTemplate={applyTemplate}
        modelAccess={modelAccess}
        session={session}
        area={sampleArea}
        onPreview={(docId, preset) => {
          tool.close();
          setSchemaModalOpen(false);
          setSampleArea(undefined);
          setActiveId(docId);
          setExtraction({ docId, preset });
        }}
        open={schemaModalOpen}
        templates={templates}
        activeTemplateId={activeTemplate?.id ?? activeTemplateId}
        customSchemas={customSchemas}
        docs={docs}
        activeDocId={activeId}
        llmConfig={llmConfig}
        onEnsureLlmConfigured={ensureLlmConfigured}
        onOpenLocalModal={() => setLocalModalOpen(true)}
        onClose={() => {
          setSchemaModalOpen(false);
          setSampleArea(undefined);
        }}
        onApply={handleApplySchemas}
        onResetDefault={handleResetSchema}
        onCreateCustomTemplate={handleCreateCustomTemplate}
        onRenameCustomTemplate={handleRenameCustomTemplate}
        onDeleteCustomTemplate={handleDeleteCustomTemplate}
        onNotify={showToast}
      />
      {!IS_DEMO_MODE && extraction && isV2(extractionDoc) && (
        <ExtractionDialog
          model={modelAccess}
          session={session}
          doc={extractionDoc}
          dest={extraction}
          onClose={() => setExtraction(undefined)}
          accept={async (trial, options, signal) => {
            const live = docsRef.current.find((d) => d.doc_id === trial.base.doc_id);
            if (!isV2(live) || live.result_revision !== extractionDoc.result_revision)
              throw new Error("REVISION_CONFLICT");
            const { next, undo, written, protectedCount } = mergeCandidate(
              live,
              trial.base,
              trial.candidate,
              options,
            );
            await session.commitAtomic(live, next, {
              undo,
              job: { ...trial.job, status: "applied" },
              signal,
            });
            if (activeId === live.doc_id && next.binding.template_id)
              setActiveTemplateId(next.binding.template_id);
            showToast(
              lang === "zh"
                ? "已写入 " + written + " 格，保留 " + protectedCount + " 个受保护值"
                : "Updated " + written + " cells, kept " + protectedCount + " protected cells",
            );
          }}
        />
      )}
      <BatchDialog batch={batch} />
      <MergeDialog imports={imports} />
      <ModelModal
        onOCR={jobs.external ? () => jobs.showRemote() : undefined}
        open={modelModalOpen}
        store={llmStore}
        onClose={() => setModelModalOpen(false)}
        onSaveProfile={handleSaveModelProfile}
        onSwitchActive={handleSwitchModelProvider}
      />
      <OcrDialog jobs={jobs} doc={active} tool={tool} />
      {exportModalOpen && templateDocs.some(isV2) ? (
        <ResultExportModal
          maxRows={session.caps?.limits.max_export_rows}
          docs={templateDocs.filter(isV2)}
          checked={[...imports.checked]}
          onClose={() => setExportModalOpen(false)}
          onNotify={showToast}
          offline={!session.caps?.features.export_v2}
          onLocal={() => setLocalModalOpen(true)}
        />
      ) : (
        <ExportModal
          open={exportModalOpen}
          docs={templateDocs}
          schema={activeSchema}
          onClose={() => setExportModalOpen(false)}
          onOpenLocalGuide={() => setLocalModalOpen(true)}
          onNotify={showToast}
        />
      )}
      <LocalRunModal open={localModalOpen} onClose={() => setLocalModalOpen(false)} onNotify={showToast} />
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
