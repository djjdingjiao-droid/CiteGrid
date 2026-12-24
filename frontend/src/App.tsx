import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchTemplates } from "./api";
import { DataPane, type DataViewMode } from "./components/DataPane";
import { ExportModal } from "./components/ExportModal";
import { LocalRunModal } from "./components/LocalRunModal";
import { ModelModal } from "./components/ModelModal";
import { PdfPane, type FocusRequest } from "./components/PdfPane";
import { SchemaModal } from "./components/SchemaModal";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { IS_DEMO_MODE } from "./config";
import type { DemoBundle } from "./data/demoData";
import {
  inferProviderLabel,
  isFieldNeedsReview,
  loadLlmConfig,
  projectSchema,
  saveLlmConfig,
} from "./fieldUtils";
import { useI18n } from "./i18n";
import type { DocState, FieldType, LLMConfig, SchemaField, TemplatePreset } from "./types";
import { useDocuments, type ExtractFinishSummary } from "./useDocuments";

function cloneDocs(docs: DocState[]): DocState[] {
  return structuredClone(docs);
}

const DEFAULT_SPLIT_RATIO = 48;
const MIN_SPLIT_RATIO = 28;
const MAX_SPLIT_RATIO = 68;
const clampSplit = (pct: number) => Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, pct));

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export default function App() {
  const { lang, t } = useI18n();
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleExtractFinished = useCallback(
    (summary: ExtractFinishSummary) => {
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

  const {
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
  } = useDocuments(handleExtractFinished);

  // 模型配置（仅存浏览器 localStorage: citegrid_llm_config）
  const [llmConfig, setLlmConfig] = useState<LLMConfig>(() => loadLlmConfig());

  // 4 个原生 <dialog> 弹窗状态
  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [localModalOpen, setLocalModalOpen] = useState(false);

  // 模板加载与中英双语投影（PRD §4.5-2；Demo 模式不请求后端）
  const [templates, setTemplates] = useState<TemplatePreset[]>([]);
  const [activeTemplateId, setActiveTemplateId] = useState("");
  const [templateLoading, setTemplateLoading] = useState(true);
  const [templateError, setTemplateError] = useState(false);
  const [customSchemas, setCustomSchemas] = useState<Record<string, SchemaField[]>>({});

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
          setTemplates(bundle.templates);
          const firstId = bundle.templates[0]?.id ?? "";
          setActiveTemplateId(firstId);
          if (firstId) {
            const seed = cloneDocs(bundle.docsByTemplate[firstId] ?? []);
            demoDocsCacheRef.current[firstId] = seed;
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
        setTemplates(res.templates);
        setActiveTemplateId((cur) => {
          if (cur && res.templates.some((tpl) => tpl.id === cur)) return cur;
          return res.templates[0]?.id ?? "";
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

  const activeTemplate = useMemo(
    () => templates.find((tpl) => tpl.id === activeTemplateId) ?? templates[0] ?? null,
    [templates, activeTemplateId],
  );
  const rawActiveSchema = useMemo(
    () => (activeTemplate ? (customSchemas[activeTemplate.id] ?? activeTemplate.schema) : []),
    [activeTemplate, customSchemas],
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

  const isSchemaCustomized = Boolean(activeTemplate && customSchemas[activeTemplate.id]);

  const [collapsed, setCollapsed] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [viewMode, setViewMode] = useState<DataViewMode>("form");
  const [filterWarningsOnly, setFilterWarningsOnly] = useState(false);
  const [activeFieldKey, setActiveFieldKey] = useState<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const focusSeqRef = useRef(0);

  // 可拖拽左右分割线状态
  const splitAreaRef = useRef<HTMLDivElement>(null);
  const [splitRatio, setSplitRatio] = useState(DEFAULT_SPLIT_RATIO);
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
        requestAnimationFrame(() => {
          if (viewMode === "form") {
            const card = document.querySelector<HTMLElement>(`.field-card[data-key="${CSS.escape(fieldKey)}"]`);
            card?.scrollIntoView({ behavior: "smooth", block: "center" });
          } else {
            const cell = document.querySelector<HTMLElement>(
              `.data-grid td[data-doc="${CSS.escape(active.doc_id)}"][data-key="${CSS.escape(fieldKey)}"]`,
            );
            cell?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
          }
        });
      }
    },
    [active, issueFocus, viewMode],
  );

  // 汇总表单击单元格 / 切换文档
  const handleSelectDocCell = useCallback(
    (docId: string, fieldKey?: string) => {
      setActiveId(docId);
      if (fieldKey) {
        issueFocus(docId, fieldKey, 0, false);
      } else {
        const target = docs.find((d) => d.doc_id === docId);
        const key =
          (activeFieldKey && activeSchema.some((s) => s.key === activeFieldKey) ? activeFieldKey : null) ??
          activeSchema.find((s) => isFieldNeedsReview(target?.fields[s.key]))?.key ??
          activeSchema[0]?.key;
        if (key) issueFocus(docId, key, 0, false);
      }
    },
    [setActiveId, docs, activeFieldKey, activeSchema, issueFocus],
  );

  const handleSelectSidebarDoc = useCallback(
    (docId: string) => {
      setActiveId(docId);
      const target = docs.find((d) => d.doc_id === docId);
      const warnKey = activeSchema.find((s) => isFieldNeedsReview(target?.fields[s.key]))?.key;
      const nextKey = warnKey ?? activeSchema[0]?.key;
      if (nextKey) issueFocus(docId, nextKey, 0, false);
    },
    [setActiveId, docs, activeSchema, issueFocus],
  );

  // 切换模板：Demo 模式下同步切换预置双语示例队列并保留当次编辑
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
      setFilterWarningsOnly(false);
    },
    [activeTemplateId, docs, replaceDocs],
  );

  // 保存 Schema 编辑
  const handleApplySchema = useCallback(
    (nextSchema: SchemaField[]) => {
      if (!activeTemplate) return;
      setCustomSchemas((prev) => ({ ...prev, [activeTemplate.id]: nextSchema }));
      setActiveFieldKey((cur) =>
        cur && nextSchema.some((s) => s.key === cur) ? cur : (nextSchema[0]?.key ?? null),
      );
      showToast(t("schema.updated", { n: nextSchema.length }));
    },
    [activeTemplate, showToast, t],
  );

  const handleResetSchema = useCallback(() => {
    if (!activeTemplate) return;
    setCustomSchemas((prev) => {
      const next = { ...prev };
      delete next[activeTemplate.id];
      return next;
    });
    showToast(t("schema.resetDone"));
  }, [activeTemplate, showToast, t]);

  // 保存模型配置（仅浏览器 localStorage，不写后端盘）
  const handleSaveModelConfig = useCallback(
    (next: LLMConfig) => {
      saveLlmConfig(next);
      setLlmConfig(next);
      showToast(
        t("model.saved", { label: `${inferProviderLabel(next.base_url)} · ${next.model}` }),
      );
    },
    [showToast, t],
  );

  // 导入拦截（Demo 模式下提示本地运行）
  const handleAddFiles = useCallback(
    (list: FileList | File[]) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastUpload"));
        setLocalModalOpen(true);
        return;
      }
      addFiles(list);
    },
    [addFiles, showToast, t],
  );

  // 提取操作
  const handleExtractAll = useCallback(() => {
    if (IS_DEMO_MODE) {
      showToast(t("demo.toastExtract"));
      return;
    }
    const ids = docs.map((d) => d.doc_id);
    const queued = enqueueExtract(ids, activeSchema, llmConfig);
    if (queued === 0) showToast(t("toast.noParsedDocs"));
  }, [docs, enqueueExtract, activeSchema, llmConfig, showToast, t]);

  const handleExtractDoc = useCallback(
    (docId: string) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      enqueueExtract([docId], activeSchema, llmConfig);
    },
    [enqueueExtract, activeSchema, llmConfig, showToast, t],
  );

  const handleRetryDoc = useCallback(
    (docId: string) => {
      if (IS_DEMO_MODE) {
        showToast(t("demo.toastExtract"));
        return;
      }
      retry(docId, activeSchema, llmConfig);
    },
    [retry, activeSchema, llmConfig, showToast, t],
  );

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
    const nextVal = toggleVerified(active.doc_id);
    showToast(nextVal ? t("toast.verified", { name: active.filename }) : t("toast.unverified"));
  }, [active, toggleVerified, showToast, t]);

  const handleApproveAndNext = useCallback(() => {
    if (!active) return;
    setVerified(active.doc_id, true);
    const idx = docs.findIndex((d) => d.doc_id === active.doc_id);
    const nextUnverified =
      docs.find((d, i) => i > idx && !d.verified) ??
      docs.find((d) => d.doc_id !== active.doc_id && !d.verified);

    if (nextUnverified) {
      const warnKey = activeSchema.find((s) => isFieldNeedsReview(nextUnverified.fields[s.key]))?.key;
      const nextKey = warnKey ?? activeSchema[0]?.key;
      setActiveId(nextUnverified.doc_id);
      if (nextKey) issueFocus(nextUnverified.doc_id, nextKey, 0, false);
      showToast(t("toast.nextDoc", { name: nextUnverified.filename }));
    } else {
      showToast(t("toast.allVerified"));
    }
  }, [active, setVerified, docs, activeSchema, setActiveId, issueFocus, showToast, t]);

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
    const otherDoc = docs.find(
      (d) => d.doc_id !== active.doc_id && Object.values(d.fields).some((f) => isFieldNeedsReview(f)),
    );
    if (otherDoc) {
      const k = activeSchema.find((s) => isFieldNeedsReview(otherDoc.fields[s.key]))?.key;
      setActiveId(otherDoc.doc_id);
      if (k) issueFocus(otherDoc.doc_id, k, 0, false);
      showToast(t("toast.jumpWarnDoc", { name: otherDoc.filename }));
    } else {
      showToast(t("toast.allCleared"));
    }
  }, [active, activeSchema, activeFieldKey, issueFocus, docs, setActiveId, showToast, t]);

  const handleUpdateField = useCallback(
    (docId: string, fieldKey: string, rawText: string, type: FieldType) => {
      updateFieldValue(docId, fieldKey, rawText, type);
    },
    [updateFieldValue],
  );

  // 分割线拖拽事件
  const handleResizerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragActiveRef.current = true;
    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleResizerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragActiveRef.current || !splitAreaRef.current) return;
    const rect = splitAreaRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rightWidth = rect.right - e.clientX;
    setSplitRatio(clampSplit((rightWidth / rect.width) * 100));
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
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setSplitRatio((v) => clampSplit(v + 2));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setSplitRatio((v) => clampSplit(v - 2));
    }
  };

  const handleExpandGrid = useCallback(() => {
    setCollapsed(true);
    setSplitRatio((v) => Math.max(v, 58));
  }, []);

  // 快捷键：⌘↵ / Ctrl+Enter 通过并下一份；↑↓ 切换字段并联动高亮
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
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
          card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleApproveAndNext, viewMode, active, filterWarningsOnly, activeSchema, activeFieldKey, issueFocus]);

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
        activeTemplateId={activeTemplateId}
        templateLoading={templateLoading}
        templateError={templateError}
        llmConfig={llmConfig}
        canExport={docs.length > 0 && activeSchema.length > 0}
        onSelectTemplate={handleSelectTemplate}
        onRetryTemplates={loadTemplates}
        onOpenModelModal={() => setModelModalOpen(true)}
        onOpenSchemaModal={() => setSchemaModalOpen(true)}
        onOpenExportModal={() => setExportModalOpen(true)}
        onOpenLocalModal={() => setLocalModalOpen(true)}
      />
      <main className="workspace">
        <Sidebar
          docs={docs}
          activeId={activeId}
          collapsed={collapsed}
          canExtract={activeSchema.length > 0}
          extractProgress={extractProgress}
          onToggle={() => setCollapsed((v) => !v)}
          onSelect={handleSelectSidebarDoc}
          onAddFiles={handleAddFiles}
          onRemove={removeDoc}
          onRetry={handleRetryDoc}
          onExtractAll={handleExtractAll}
          onCancelExtract={cancelExtract}
          onOpenLocalModal={() => setLocalModalOpen(true)}
        />
        <div
          ref={splitAreaRef}
          className={`split-area${resizing ? " is-resizing" : ""}`}
          style={{ ["--right-pane-ratio" as string]: `${splitRatio}%` }}
        >
          <PdfPane
            doc={active}
            schema={activeSchema}
            sidebarCollapsed={collapsed}
            onExpandSidebar={() => setCollapsed(false)}
            activeFieldKey={activeFieldKey}
            focusRequest={focusRequest}
            onSelectField={handleSelectFieldFromPdf}
            demoPdfFiles={demoPdfFiles}
          />

          <div
            className={`split-resizer${resizing ? " dragging" : ""}`}
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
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
            docs={docs}
            activeDoc={active}
            schema={activeSchema}
            templateName={activeTemplateName}
            viewMode={viewMode}
            filterWarningsOnly={filterWarningsOnly}
            activeFieldKey={activeFieldKey}
            canExtract={activeSchema.length > 0}
            onChangeView={setViewMode}
            onToggleFilterWarnings={() => setFilterWarningsOnly((v) => !v)}
            onJumpNextWarning={handleJumpNextWarning}
            onSelectField={handleSelectFieldFromForm}
            onSelectDocCell={handleSelectDocCell}
            onUpdateField={handleUpdateField}
            onConfirmField={handleConfirmField}
            onRestoreField={handleRestoreField}
            onExtractDoc={handleExtractDoc}
            onCancelExtract={cancelExtract}
            onRetryDoc={handleRetryDoc}
            onToggleVerified={handleToggleVerified}
            onApproveAndNext={handleApproveAndNext}
            onExpandGrid={handleExpandGrid}
          />
        </div>
        {draggingFiles && <div className="drop-overlay">{t("drop.hint")}</div>}
      </main>
      <SchemaModal
        open={schemaModalOpen}
        rawSchema={rawActiveSchema}
        isCustomized={isSchemaCustomized}
        onClose={() => setSchemaModalOpen(false)}
        onApply={handleApplySchema}
        onResetDefault={handleResetSchema}
        onNotify={showToast}
      />
      <ModelModal
        open={modelModalOpen}
        config={llmConfig}
        onClose={() => setModelModalOpen(false)}
        onSave={handleSaveModelConfig}
      />
      <ExportModal
        open={exportModalOpen}
        docs={docs}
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
      <div className={`toast${toastMsg ? " show" : ""}`} role="status" aria-live="polite">
        {toastMsg}
      </div>
    </div>
  );
}
