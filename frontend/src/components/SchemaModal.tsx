import { generateDesign, recoverDesign } from "../generateDesign";
import { operationMessage } from "../clientV2";
import { modelLabel, type ModelAccess } from "../smartRequest";
import { partitionDraft, type DesignView, type DraftCandidate } from "../schemaDesign";
import type { Session } from "../useDocumentImport";
import type { SelectionDraft } from "../selection";
import { TemplateRules, settingsFor, type RuleSettings } from "./TemplateRules";
import { isExtended, templateDefinition } from "../templateV2";
import type { Structure } from "../typesV2";
import { Icon } from "./Icon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChangeEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { ApiError, generateSchema } from "../api";
import { IS_DEMO_MODE } from "../config";
import { triggerBlobDownload } from "../exportUtils";
import {
  applySchemaFieldEdits,
  createCustomTemplateId,
  normalizeSchemaFieldKey,
  parseTemplateImport,
  projectField,
  SchemaImportError,
  serializeTemplateExport,
} from "../fieldUtils";
import { translate, useI18n } from "../i18n";
import type {
  DocState,
  FieldType,
  GeneratedSchemaField,
  GenerateSchemaResponse,
  Lang,
  LLMConfig,
  SchemaField,
  TemplatePreset,
  Warning,
} from "../types";
import { ModalDialog } from "./ModalDialog";

const FIELD_TYPES: FieldType[] = ["String", "Number", "Date", "List"];
const MAX_FIELD_OPTIONS = [5, 8, 12, 15] as const;
const AUTO_SCROLL_EDGE = 44;
const AUTO_SCROLL_MAX_SPEED = 10;

interface DragState {
  id: string;
  fromIndex: number;
  toIndex: number;
  offsetY: number;
  stepY: number;
}

interface DragSession {
  pointerId: number;
  id: string;
  fromIndex: number;
  toIndex: number;
  startClientY: number;
  lastClientY: number;
  initialScrollTop: number;
  scrollEl: HTMLElement | null;
  rects: Array<{ top: number; height: number }>;
  stepY: number;
  minOffsetY: number;
  maxOffsetY: number;
  rafId: number | null;
}

function reorderList<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return items;
  }
  const next = items.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

interface DraftRow {
  detail?: boolean;
  required?: boolean;
  id: string;
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  origField: SchemaField | null;
}

type AiCandidateRow = DraftCandidate;

interface AiDraftState {
  structure?: Structure;
  reasons?: string[];
  preview?: DesignView["preview"];
  estimate?: number;
  suggestedNameZh: string;
  suggestedNameEn: string;
  initialShownName: string;
  editedName: string;
  model: string;
  generateMs: number;
  warnings: Warning[];
  sampleDocId: string | null;
  items: AiCandidateRow[];
}

export interface Props {
  v2?: boolean;
  area?: SelectionDraft;
  modelAccess: ModelAccess;
  session: Session;
  onPreview: (id: string, tpl: TemplatePreset) => void;
  onApplyTemplate: (tpl: TemplatePreset) => void;
  open: boolean;
  templates: TemplatePreset[];
  activeTemplateId: string;
  customSchemas: Record<string, SchemaField[]>;
  docs: DocState[];
  activeDocId: string | null;
  llmConfig: LLMConfig;
  onEnsureLlmConfigured: () => boolean;
  onOpenLocalModal: () => void;
  onClose: () => void;
  onApply: (updates: Record<string, SchemaField[]>) => void;
  onResetDefault: (templateId: string) => void;
  onCreateCustomTemplate: (template: TemplatePreset, sampleDocId?: string | null) => void;
  onRenameCustomTemplate: (templateId: string, nextName: string) => void;
  onDeleteCustomTemplate: (templateId: string) => void;
  onNotify: (msg: string) => void;
}

let draftSeq = 0;

function getTemplateRawSchema(
  tpl: TemplatePreset,
  customSchemas: Record<string, SchemaField[]>,
): SchemaField[] {
  if (tpl.builtin === false) return tpl.schema;
  return customSchemas[tpl.id] ?? tpl.schema;
}

function buildDraftRows(rawSchema: SchemaField[], lang: Lang, detail = false): DraftRow[] {
  return rawSchema.map((f) => {
    const projected = projectField(f, lang);
    return {
      id: `r_${++draftSeq}`,
      key: f.key,
      label: projected.label,
      type: f.type,
      desc: projected.desc,
      origField: f,
      detail,
      required: f.required,
    };
  });
}

function createEmptyDraftRow(existingKeys: Set<string>): DraftRow {
  let candidate = `custom_${Date.now().toString().slice(-4)}`;
  let suffix = 1;
  while (existingKeys.has(candidate)) {
    candidate = `custom_${Date.now().toString().slice(-4)}_${suffix++}`;
  }
  return {
    id: `r_${++draftSeq}`,
    key: candidate,
    label: "",
    type: "String",
    desc: "",
    origField: null,
  };
}

function isGenericDefaultTemplateName(name: string): boolean {
  return /^自定义模板(\s+\d+)?$/.test(name.trim()) || /^Custom Template(\s+\d+)?$/i.test(name.trim());
}

type DemoPresetId = "lease" | "po";

function buildDemoPresetResponse(
  presetId: DemoPresetId,
  lang: Lang,
  maxFields: number,
  existingKeys: string[],
): GenerateSchemaResponse {
  const usedKeys = new Set<string>(existingKeys.map((k) => k.trim().toLowerCase()).filter(Boolean));
  const rawList: GeneratedSchemaField[] =
    presetId === "lease"
      ? lang === "en"
        ? [
            {
              key: "lessor",
              label: "Lessor (Party A)",
              type: "String",
              desc: "Full legal name of the property owner or landlord",
              sample_value: "Nebula Properties Co., Ltd.",
            },
            {
              key: "lessee",
              label: "Lessee (Party B)",
              type: "String",
              desc: "Full legal name of the tenant or renting company",
              sample_value: "Horizon AI Labs Inc.",
            },
            {
              key: "property_address",
              label: "Property Address",
              type: "String",
              desc: "Complete street address and unit number of the leased premises",
              sample_value: "Suite 1802, 88 Century Ave, Pudong, Shanghai",
            },
            {
              key: "monthly_rent",
              label: "Monthly Rent",
              type: "Number",
              desc: "Monthly rent payable as a pure numeric amount",
              sample_value: "28500",
            },
            {
              key: "security_deposit",
              label: "Security Deposit",
              type: "Number",
              desc: "Refundable lease security deposit numeric amount",
              sample_value: "57000",
            },
            {
              key: "lease_start_date",
              label: "Lease Start Date",
              type: "Date",
              desc: "Lease commencement date in YYYY-MM-DD format",
              sample_value: "2026-04-01",
            },
            {
              key: "lease_end_date",
              label: "Lease End Date",
              type: "Date",
              desc: "Lease expiration date in YYYY-MM-DD format",
              sample_value: "2028-03-31",
            },
            {
              key: "breach_clauses",
              label: "Breach & Penalty Clauses",
              type: "List",
              desc: "Key default, late payment, and early termination penalty clauses",
              sample_value:
                "0.05%/day late fee after 10 days, 2 months rent penalty for unauthorized sublease",
            },
          ]
        : [
            {
              key: "lessor",
              label: "出租方（甲方）",
              type: "String",
              desc: "合同首部标注的房屋产权人或出租公司完整名称",
              sample_value: "上海星云置业有限公司",
            },
            {
              key: "lessee",
              label: "承租方（乙方）",
              type: "String",
              desc: "承租房屋的个人姓名或企业全称",
              sample_value: "远景智算科技（上海）有限公司",
            },
            {
              key: "property_address",
              label: "租赁房屋地址",
              type: "String",
              desc: "租赁标的物完整坐落地址与门牌室号",
              sample_value: "上海市浦东新区世纪大道88号1802室",
            },
            {
              key: "monthly_rent",
              label: "月租金（元）",
              type: "Number",
              desc: "每月应付租金纯数字金额（不含货币符号）",
              sample_value: "28500",
            },
            {
              key: "security_deposit",
              label: "履约押金（元）",
              type: "Number",
              desc: "合同约定的房屋租赁保证金/押金纯数字金额",
              sample_value: "57000",
            },
            {
              key: "lease_start_date",
              label: "租期起始日期",
              type: "Date",
              desc: "YYYY-MM-DD 格式的租赁起算日期",
              sample_value: "2026-04-01",
            },
            {
              key: "lease_end_date",
              label: "租期截止日期",
              type: "Date",
              desc: "YYYY-MM-DD 格式的租赁届满日期",
              sample_value: "2028-03-31",
            },
            {
              key: "breach_clauses",
              label: "违约责任条款",
              type: "List",
              desc: "逾期付款滞纳金、提前退租或擅自转租的违约金核心条款",
              sample_value: "逾期超10日按日万分之五计滞纳金, 擅自转租没收2个月押金",
            },
          ]
      : lang === "en"
        ? [
            {
              key: "po_number",
              label: "PO Number",
              type: "String",
              desc: "Unique purchase order reference code at top of document",
              sample_value: "PO-2026-09412",
            },
            {
              key: "order_date",
              label: "Order Date",
              type: "Date",
              desc: "Purchase order issue date in YYYY-MM-DD format",
              sample_value: "2026-11-18",
            },
            {
              key: "supplier_name",
              label: "Supplier Name",
              type: "String",
              desc: "Full legal name of the vendor fulfilling the order",
              sample_value: "Apex Precision Components Ltd.",
            },
            {
              key: "buyer_name",
              label: "Buyer Company",
              type: "String",
              desc: "Purchasing organization legal entity name",
              sample_value: "CloudMatrix Robotics Inc.",
            },
            {
              key: "line_items",
              label: "Ordered Items",
              type: "List",
              desc: "List of purchased SKUs or item descriptions with quantities",
              sample_value: "Brushless Servo Motor x40, Harmonic Reducer Gearset x40",
            },
            {
              key: "subtotal_amount",
              label: "Subtotal (Excl. Tax)",
              type: "Number",
              desc: "Pre-tax order subtotal numeric amount",
              sample_value: "128000",
            },
            {
              key: "total_amount",
              label: "Total Amount (Incl. Tax)",
              type: "Number",
              desc: "Final tax-inclusive payable order total",
              sample_value: "144640",
            },
            {
              key: "delivery_date",
              label: "Delivery Due Date",
              type: "Date",
              desc: "Committed shipment arrival date in YYYY-MM-DD format",
              sample_value: "2026-12-15",
            },
          ]
        : [
            {
              key: "po_number",
              label: "采购订单号",
              type: "String",
              desc: "订单右上角或首部标注的唯一采购单编号",
              sample_value: "PO-2026-09412",
            },
            {
              key: "order_date",
              label: "下单日期",
              type: "Date",
              desc: "YYYY-MM-DD 格式的订单签发日期",
              sample_value: "2026-11-18",
            },
            {
              key: "supplier_name",
              label: "供应商名称",
              type: "String",
              desc: "供货方企业完整法定名称",
              sample_value: "苏州精锐传动组件有限公司",
            },
            {
              key: "buyer_name",
              label: "采购方名称",
              type: "String",
              desc: "下达采购订单的买方公司全称",
              sample_value: "云矩具身智能科技有限公司",
            },
            {
              key: "line_items",
              label: "采购物料明细",
              type: "List",
              desc: "订单表格中的核心物料名称与采购数量列表",
              sample_value: "无刷伺服电机×40台, 谐波减速器模组×40套",
            },
            {
              key: "subtotal_amount",
              label: "不含税金额（元）",
              type: "Number",
              desc: "税前货款小计纯数字金额",
              sample_value: "128000",
            },
            {
              key: "total_amount",
              label: "含税总金额（元）",
              type: "Number",
              desc: "价税合计最终应付总金额纯数字",
              sample_value: "144640",
            },
            {
              key: "delivery_date",
              label: "要求交货日期",
              type: "Date",
              desc: "YYYY-MM-DD 格式的约定最晚到货日期",
              sample_value: "2026-12-15",
            },
          ];

  const fields = rawList.slice(0, maxFields).map((f, idx) => ({
    ...f,
    key: normalizeSchemaFieldKey(f.key, usedKeys, idx + 1),
  }));

  return {
    suggested_name: presetId === "lease" ? "房屋租赁合同" : "采购订单",
    suggested_name_en: presetId === "lease" ? "Lease Agreement" : "Purchase Order",
    model: "demo-preset",
    generate_ms: 360,
    warnings: [],
    fields,
  };
}

export function SchemaModal({
  v2,
  onApplyTemplate,
  area,
  modelAccess,
  session,
  onPreview,
  open,
  templates,
  activeTemplateId,
  customSchemas,
  docs,
  activeDocId,
  llmConfig,
  onEnsureLlmConfigured,
  onOpenLocalModal,
  onClose,
  onApply,
  onResetDefault,
  onCreateCustomTemplate,
  onRenameCustomTemplate,
  onDeleteCustomTemplate,
  onNotify,
}: Props) {
  const { lang, t, err, warn } = useI18n();
  const [rules, setRules] = useState<Record<string, RuleSettings>>({});
  const [structures, setStructures] = useState<Record<string, Structure>>({});
  const [editingTemplateId, setEditingTemplateId] = useState(activeTemplateId);
  const [stagedTemplates, setStagedTemplates] = useState<TemplatePreset[]>([]);
  const [draftsByTpl, setDraftsByTpl] = useState<Record<string, DraftRow[]>>({});
  const [dirtyMap, setDirtyMap] = useState<Record<string, boolean>>({});
  const [dragState, setDragState] = useState<DragState | null>(null);

  // 自定义模板重命名与删除确认状态
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteTpl, setConfirmDeleteTpl] = useState<TemplatePreset | null>(null);

  // AI 生成字段面板状态
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [sampleDocId, setSampleDocId] = useState<string>("");
  const [aiPrompt, setAiPrompt] = useState("");
  const [hint, setHint] = useState<Structure | "auto">("auto");
  const [savedDraft, setSavedDraft] = useState<{ sample: string; template: TemplatePreset }>();
  const [recoverable, setRecoverable] = useState(false);
  const [maxFields, setMaxFields] = useState<number>(8);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<AiDraftState | null>(null);

  const pendingFocusIdRef = useRef<string | null>(null);
  const pendingHandleFocusIdRef = useRef<string | null>(null);
  const labelInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());
  const handleRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const tabRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const demoTimerRef = useRef<number | null>(null);
  const prevOpenRef = useRef(false);

  const allTemplates = useMemo(() => [...templates, ...stagedTemplates], [templates, stagedTemplates]);
  const builtinTemplates = useMemo(() => allTemplates.filter((tpl) => tpl.builtin !== false), [allTemplates]);
  const customTemplates = useMemo(() => allTemplates.filter((tpl) => tpl.builtin === false), [allTemplates]);

  const sampleDocs = useMemo(
    () =>
      docs.filter(
        (d) =>
          d.status !== "parsing" &&
          d.pages.length > 0 &&
          !d.doc_id.startsWith("local_") &&
          !d.active_job_id &&
          (!v2 || !!d.blocks.length),
      ),
    [docs, v2],
  );
  const selectedArea = area?.doc_id === sampleDocId ? area : undefined;

  const currentTemplate = useMemo(
    () => allTemplates.find((tpl) => tpl.id === editingTemplateId) ?? null,
    [allTemplates, editingTemplateId],
  );
  const isCurrentCustom = currentTemplate?.builtin === false;
  const isCurrentStaged = useMemo(
    () => stagedTemplates.some((tpl) => tpl.id === editingTemplateId),
    [stagedTemplates, editingTemplateId],
  );

  const rows = draftsByTpl[editingTemplateId] ?? [];
  const structure = structures[editingTemplateId] ?? currentTemplate?.structure ?? "single";
  const zh = lang === "zh";
  const levelNames = {
    single: zh ? "一份一行" : "One row per file",
    records: zh ? "每条一行" : "One row per record",
    master_detail: zh ? "基本信息和明细" : "Main fields and details",
  };
  function buildTemplate(tpl: TemplatePreset) {
    const type = structures[tpl.id] ?? tpl.structure ?? "single";
    const main: SchemaField[] = [],
      detail: SchemaField[] = [];
    for (const r of draftsByTpl[tpl.id] ?? []) {
      if (!r.label.trim()) continue;
      const f = applySchemaFieldEdits(
        r.origField,
        { key: r.key, label: r.label, type: r.type, desc: r.desc },
        lang,
      );
      if (r.required) f.required = true;
      else delete f.required;
      (type === "records" || (type === "master_detail" && r.detail) ? detail : main).push(f);
    }
    const settings = rules[tpl.id] ?? settingsFor(tpl, type);
    const result = {
      ...tpl,
      structure: type,
      schema: main,
      row_schema: detail,
      ...settings,
      template_revision: (tpl.template_revision ?? 0) + 1,
    };
    return { ...result, ...templateDefinition(result) };
  }
  function selectStructure(type: Structure) {
    const previous = structure;
    setRules((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== editingTemplateId)));
    setStructures((s) => ({ ...s, [editingTemplateId]: type }));
    updateCurrentRows((items) =>
      items.map((r, i) => ({
        ...r,
        detail:
          type === "records" ||
          (type === "master_detail" && (previous === "records" ? i > 0 : (r.detail ?? false))),
      })),
    );
  }
  const isCurrentBuiltinCustomized = Boolean(
    !isCurrentCustom && editingTemplateId && customSchemas[editingTemplateId],
  );
  const hasAnyDirty = Object.values(dirtyMap).some(Boolean) || stagedTemplates.length > 0;

  const abortAiGeneration = useCallback(() => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
    }
    if (demoTimerRef.current !== null) {
      window.clearTimeout(demoTimerRef.current);
      demoTimerRef.current = null;
    }
    setAiGenerating(false);
  }, []);

  useEffect(() => () => abortAiGeneration(), [abortAiGeneration]);

  // 若选中的样本 PDF 被移除，自动回退为「不使用样本 PDF」
  useEffect(() => {
    if (sampleDocId && !sampleDocs.some((d) => d.doc_id === sampleDocId)) {
      setSampleDocId("");
    }
  }, [sampleDocId, sampleDocs]);

  // 切换模板 Tab 时自动将该 Tab 滚动到可视区域，并退出重命名态
  useEffect(() => {
    if (!open || !editingTemplateId) return;
    setIsRenaming(false);
    const tabEl = tabRefs.current.get(editingTemplateId);
    tabEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, editingTemplateId]);

  useEffect(() => {
    if (isRenaming) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [isRenaming]);

  const updateCurrentRows = useCallback(
    (updater: (prev: DraftRow[]) => DraftRow[]) => {
      if (!editingTemplateId) return;
      setDraftsByTpl((prev) => ({
        ...prev,
        [editingTemplateId]: updater(prev[editingTemplateId] ?? []),
      }));
      setDirtyMap((prev) => (prev[editingTemplateId] ? prev : { ...prev, [editingTemplateId]: true }));
    },
    [editingTemplateId],
  );

  const stopAutoScroll = useCallback(() => {
    const session = dragSessionRef.current;
    if (session && session.rafId !== null) {
      cancelAnimationFrame(session.rafId);
      session.rafId = null;
    }
  }, []);

  const cancelDrag = useCallback(() => {
    stopAutoScroll();
    dragSessionRef.current = null;
    setDragState(null);
  }, [stopAutoScroll]);

  const computeDragMetrics = useCallback((session: DragSession) => {
    const scrollDelta = session.scrollEl ? session.scrollEl.scrollTop - session.initialScrollTop : 0;
    const rawOffsetY = session.lastClientY - session.startClientY + scrollDelta;
    const offsetY = Math.max(session.minOffsetY, Math.min(session.maxOffsetY, rawOffsetY));
    const dragRect = session.rects[session.fromIndex];
    const dragCenter = dragRect.top + dragRect.height / 2 + offsetY;

    let toIndex = session.fromIndex;
    if (offsetY > 0) {
      for (let i = session.fromIndex + 1; i < session.rects.length; i += 1) {
        const rect = session.rects[i];
        if (dragCenter > rect.top + rect.height / 2) toIndex = i;
      }
    } else if (offsetY < 0) {
      for (let i = session.fromIndex - 1; i >= 0; i -= 1) {
        const rect = session.rects[i];
        if (dragCenter < rect.top + rect.height / 2) toIndex = i;
      }
    }

    session.toIndex = toIndex;
    setDragState({
      id: session.id,
      fromIndex: session.fromIndex,
      toIndex,
      offsetY,
      stepY: session.stepY,
    });
  }, []);

  const startAutoScrollIfNeeded = useCallback(() => {
    const session = dragSessionRef.current;
    if (!session || !session.scrollEl || session.rafId !== null) return;

    const tick = () => {
      const cur = dragSessionRef.current;
      if (!cur || !cur.scrollEl) return;
      const box = cur.scrollEl.getBoundingClientRect();
      let speed = 0;
      if (cur.lastClientY < box.top + AUTO_SCROLL_EDGE && cur.scrollEl.scrollTop > 0) {
        const ratio = Math.min(1, (box.top + AUTO_SCROLL_EDGE - cur.lastClientY) / AUTO_SCROLL_EDGE);
        speed = -Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED);
      } else if (
        cur.lastClientY > box.bottom - AUTO_SCROLL_EDGE &&
        cur.scrollEl.scrollTop + cur.scrollEl.clientHeight < cur.scrollEl.scrollHeight
      ) {
        const ratio = Math.min(1, (cur.lastClientY - (box.bottom - AUTO_SCROLL_EDGE)) / AUTO_SCROLL_EDGE);
        speed = Math.ceil(ratio * AUTO_SCROLL_MAX_SPEED);
      }

      if (speed !== 0) {
        cur.scrollEl.scrollTop += speed;
        computeDragMetrics(cur);
        cur.rafId = requestAnimationFrame(tick);
      } else {
        cur.rafId = null;
      }
    };

    session.rafId = requestAnimationFrame(tick);
  }, [computeDragMetrics]);

  useEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (focusId) {
      const input = labelInputRefs.current.get(focusId);
      if (input) {
        input.focus();
        input.scrollIntoView({ block: "nearest" });
        pendingFocusIdRef.current = null;
      }
    }
    const handleFocusId = pendingHandleFocusIdRef.current;
    if (handleFocusId) {
      const handle = handleRefs.current.get(handleFocusId);
      if (handle) {
        handle.focus();
        handle.scrollIntoView({ block: "nearest" });
        pendingHandleFocusIdRef.current = null;
      }
    }
  }, [draftsByTpl, editingTemplateId]);

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) {
      cancelDrag();
      abortAiGeneration();
      setConfirmDeleteTpl(null);
      setIsRenaming(false);
      return;
    }
    if (!justOpened) return;
    cancelDrag();
    abortAiGeneration();
    pendingFocusIdRef.current = null;
    pendingHandleFocusIdRef.current = null;

    const initialTplId =
      activeTemplateId && templates.some((tpl) => tpl.id === activeTemplateId)
        ? activeTemplateId
        : (templates[0]?.id ?? "");
    const nextDrafts: Record<string, DraftRow[]> = {};
    for (const tpl of templates) {
      nextDrafts[tpl.id] = [
        ...buildDraftRows(getTemplateRawSchema(tpl, customSchemas), lang),
        ...buildDraftRows(tpl.row_schema ?? [], lang, true),
      ];
    }

    const defaultSampleId =
      activeDocId && sampleDocs.some((d) => d.doc_id === activeDocId) ? activeDocId : "";

    setStagedTemplates([]);
    setStructures({});
    setRules({});
    setEditingTemplateId(initialTplId);
    setDraftsByTpl(nextDrafts);
    setDirtyMap({});
    setIsRenaming(false);
    setConfirmDeleteTpl(null);
    setAiPanelOpen(!!area);
    setHint("auto");
    setSavedDraft(undefined);
    setRecoverable(false);
    if (modelAccess.enabled && session.db.current) {
      void session.db.current
        .jobs(session.sessionId)
        .then((items) =>
          setRecoverable(
            items.some(
              (j) => j.operation === "generate" && j.provider_config_revision === modelAccess.revision,
            ),
          ),
        )
        .catch(() => {});
    }
    setSampleDocId(area?.doc_id ?? defaultSampleId);
    setAiPrompt("");
    setMaxFields(8);
    setAiError(null);
    setAiDraft(null);
  }, [
    open,
    activeTemplateId,
    templates,
    customSchemas,
    lang,
    activeDocId,
    sampleDocs,
    cancelDrag,
    abortAiGeneration,
  ]);

  useEffect(() => {
    if (!dragState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelDrag();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [dragState, cancelDrag]);

  useEffect(() => () => stopAutoScroll(), [stopAutoScroll]);

  const handleDragPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, rowId: string, index: number) => {
    if (rows.length <= 1) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const listEl = listRef.current;
    if (!listEl) return;

    const rowEls = Array.from(listEl.querySelectorAll<HTMLElement>(".schema-edit-row"));
    if (rowEls.length !== rows.length) return;

    e.preventDefault();
    const rects = rowEls.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, height: r.height };
    });
    const listStyle = getComputedStyle(listEl);
    const gap = Number.parseFloat(listStyle.rowGap || listStyle.gap) || 8;
    const dragRect = rects[index];
    const firstRect = rects[0];
    const lastRect = rects[rects.length - 1];
    const stepY = dragRect.height + gap;

    const minByEdge = firstRect.top - dragRect.top - 12;
    const minByCenter = firstRect.top + firstRect.height / 2 - (dragRect.top + dragRect.height / 2) - 16;
    const maxByEdge = lastRect.top + lastRect.height - (dragRect.top + dragRect.height) + 12;
    const maxByCenter = lastRect.top + lastRect.height / 2 - (dragRect.top + dragRect.height / 2) + 16;

    const scrollEl = listEl.closest<HTMLElement>(".modal-body");
    dragSessionRef.current = {
      pointerId: e.pointerId,
      id: rowId,
      fromIndex: index,
      toIndex: index,
      startClientY: e.clientY,
      lastClientY: e.clientY,
      initialScrollTop: scrollEl?.scrollTop ?? 0,
      scrollEl,
      rects,
      stepY,
      minOffsetY: Math.min(minByEdge, minByCenter),
      maxOffsetY: Math.max(maxByEdge, maxByCenter),
      rafId: null,
    };

    e.currentTarget.setPointerCapture(e.pointerId);
    setDragState({ id: rowId, fromIndex: index, toIndex: index, offsetY: 0, stepY });
  };

  const handleDragPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    session.lastClientY = e.clientY;
    computeDragMetrics(session);
    startAutoScrollIfNeeded();
  };

  const finishDrag = (pointerId: number, shouldCommit: boolean) => {
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== pointerId) return;
    const { fromIndex, toIndex } = session;
    stopAutoScroll();
    dragSessionRef.current = null;
    setDragState(null);
    if (shouldCommit && fromIndex !== toIndex) {
      updateCurrentRows((prev) => reorderList(prev, fromIndex, toIndex));
    }
  };

  const handleDragKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, rowId: string, index: number) => {
    if (e.key === "ArrowUp" && index > 0) {
      e.preventDefault();
      pendingHandleFocusIdRef.current = rowId;
      updateCurrentRows((prev) => reorderList(prev, index, index - 1));
    } else if (e.key === "ArrowDown" && index < rows.length - 1) {
      e.preventDefault();
      pendingHandleFocusIdRef.current = rowId;
      updateCurrentRows((prev) => reorderList(prev, index, index + 1));
    }
  };

  const handleSwitchTab = (tplId: string) => {
    if (tplId === editingTemplateId) return;
    cancelDrag();
    setEditingTemplateId(tplId);
  };

  const updateRow = (id: string, patch: Partial<DraftRow>) => {
    updateCurrentRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addRow = () => {
    const existingKeys = new Set(rows.map((r) => r.key));
    const newRow = createEmptyDraftRow(existingKeys);
    newRow.detail = structure !== "single";
    pendingFocusIdRef.current = newRow.id;
    updateCurrentRows((prev) => [...prev, newRow]);
  };

  const removeRow = (id: string) => {
    if (rows.length <= 1) {
      onNotify(t("schema.minOne"));
      return;
    }
    updateCurrentRows((prev) => prev.filter((r) => r.id !== id));
  };

  // ---- M2: 新建空白自定义模板（默认展开 AI 生成字段面板） ----
  const handleCreateBlankTemplate = () => {
    cancelDrag();
    const existingNames = new Set(
      allTemplates.flatMap((tpl) => [tpl.name.toLowerCase(), tpl.name_en.toLowerCase()]),
    );
    let seq = customTemplates.length + 1;
    let nameZh = translate("zh", "schema.tpl.defaultName", { n: seq });
    let nameEn = translate("en", "schema.tpl.defaultName", { n: seq });
    while (existingNames.has(nameZh.toLowerCase()) || existingNames.has(nameEn.toLowerCase())) {
      seq += 1;
      nameZh = translate("zh", "schema.tpl.defaultName", { n: seq });
      nameEn = translate("en", "schema.tpl.defaultName", { n: seq });
    }

    const newId = createCustomTemplateId(allTemplates.map((tpl) => tpl.id));
    const blankTpl: TemplatePreset = {
      id: newId,
      name: nameZh,
      name_en: nameEn,
      schema: [],
      builtin: false,
      created_at: new Date().toISOString(),
    };
    const starterRow = createEmptyDraftRow(new Set());

    setStagedTemplates((prev) => [...prev, blankTpl]);
    setDraftsByTpl((prev) => ({ ...prev, [newId]: [starterRow] }));
    setDirtyMap((prev) => ({ ...prev, [newId]: true }));
    setEditingTemplateId(newId);
    setAiPanelOpen(true);
  };

  // ---- M2: 重命名自定义模板 ----
  const handleStartRename = () => {
    if (!currentTemplate || currentTemplate.builtin !== false) return;
    setRenameValue(lang === "en" ? currentTemplate.name_en : currentTemplate.name);
    setIsRenaming(true);
  };

  const handleCommitRename = () => {
    if (!currentTemplate || currentTemplate.builtin !== false) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      onNotify(t("schema.tpl.renameEmpty"));
      renameInputRef.current?.focus();
      return;
    }

    if (isCurrentStaged) {
      setStagedTemplates((prev) =>
        prev.map((tpl) => {
          if (tpl.id !== currentTemplate.id) return tpl;
          if (lang === "en") {
            const syncZh = tpl.name === tpl.name_en || isGenericDefaultTemplateName(tpl.name);
            return { ...tpl, name_en: trimmed, name: syncZh ? trimmed : tpl.name };
          }
          const syncEn = tpl.name_en === tpl.name || isGenericDefaultTemplateName(tpl.name_en);
          return { ...tpl, name: trimmed, name_en: syncEn ? trimmed : tpl.name_en };
        }),
      );
      setIsRenaming(false);
      onNotify(t("schema.tpl.renamedToast", { name: trimmed }));
      return;
    }

    onRenameCustomTemplate(currentTemplate.id, trimmed);
    setIsRenaming(false);
  };

  // ---- M2: 导出单套模板 JSON (.citegrid-schema.json) ----
  const handleExportTemplateJson = () => {
    if (!currentTemplate || currentTemplate.builtin !== false) return;
    let definition: TemplatePreset;
    try {
      definition = buildTemplate(currentTemplate);
    } catch {
      onNotify(zh ? "请检查字段层级和区域规则引用。" : "Check field levels and references in region rules.");
      return;
    }
    const anchors =
      definition.regions?.flatMap((r) =>
        r.kind === "table"
          ? [...(r.header ?? []), ...r.stop_labels]
          : r.kind === "label"
            ? [r.anchor.text]
            : [],
      ) ?? [];
    if (
      anchors.length &&
      !window.confirm(
        (zh
          ? "分享前请检查以下标签和表头，确认继续？\n"
          : "Review these labels before sharing. Continue?\n") + anchors.join(" · "),
      )
    )
      return;
    const { content, filename } = serializeTemplateExport(definition);
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    triggerBlobDownload(blob, filename);
    onNotify(t("schema.tpl.exportedToast", { filename }));
  };

  // ---- M2: 导入单套模板 JSON (.citegrid-schema.json) ----
  const handleImportFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    try {
      const rawText = await file.text();
      const imported = parseTemplateImport(
        rawText,
        allTemplates.map((tpl) => tpl.id),
      );
      if (!v2 && isExtended(imported)) {
        onNotify(
          zh
            ? "此模板包含新版功能，请先升级本地服务。"
            : "Update the local server to use the features in this template.",
        );
        return;
      }
      onCreateCustomTemplate(imported, null);
      setDraftsByTpl((prev) => ({
        ...prev,
        [imported.id]: [
          ...buildDraftRows(imported.schema, lang),
          ...buildDraftRows(imported.row_schema ?? [], lang, true),
        ],
      }));
      setDirtyMap((prev) => {
        const next = { ...prev };
        delete next[imported.id];
        return next;
      });
      setEditingTemplateId(imported.id);
      const displayName = lang === "en" ? imported.name_en : imported.name;
      onNotify(
        t("schema.tpl.importedToast", {
          name: displayName,
          n: imported.schema.length + (imported.row_schema?.length ?? 0),
        }),
      );
    } catch (errObj) {
      if (errObj instanceof SchemaImportError) {
        onNotify(t(`schema.tpl.importErr.${errObj.code}`));
      } else {
        onNotify(t("schema.tpl.importErr.INVALID_JSON"));
      }
    }
  };

  // ---- M2: 删除自定义模板（若尚未落盘直接移除；已落盘弹窗二次确认） ----
  const handleRequestDeleteTemplate = () => {
    if (!currentTemplate || currentTemplate.builtin !== false) return;
    cancelDrag();
    if (isCurrentStaged) {
      const targetId = currentTemplate.id;
      const nextFallbackId =
        (activeTemplateId !== targetId && templates.some((tpl) => tpl.id === activeTemplateId)
          ? activeTemplateId
          : templates[0]?.id) ?? "";
      setStagedTemplates((prev) => prev.filter((tpl) => tpl.id !== targetId));
      setDraftsByTpl((prev) => {
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
      setDirtyMap((prev) => {
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
      setEditingTemplateId(nextFallbackId);
      return;
    }
    setConfirmDeleteTpl(currentTemplate);
  };

  const handleConfirmDeleteTemplate = () => {
    if (!confirmDeleteTpl) return;
    const targetId = confirmDeleteTpl.id;
    const remaining = allTemplates.filter((tpl) => tpl.id !== targetId);
    const nextFallbackId = remaining[0]?.id ?? "";

    setConfirmDeleteTpl(null);
    setDraftsByTpl((prev) => {
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
    setDirtyMap((prev) => {
      const next = { ...prev };
      delete next[targetId];
      return next;
    });
    setEditingTemplateId(nextFallbackId);
    onDeleteCustomTemplate(targetId);
  };

  // ---- M1: AI 生成字段 ----
  const populateAiDraftFromResponse = useCallback(
    (res: DesignView, usedSampleDocId: string | null) => {
      const shownName = lang === "en" ? res.suggested_name_en : res.suggested_name;
      setAiDraft({
        structure: res.structure,
        reasons: res.reasons,
        preview: res.preview,
        estimate: res.estimate,
        suggestedNameZh: res.suggested_name,
        suggestedNameEn: res.suggested_name_en,
        initialShownName: shownName,
        editedName: shownName,
        model: res.model,
        generateMs: res.generate_ms,
        warnings: res.warnings,
        sampleDocId: usedSampleDocId,
        items: res.fields.map((f) => ({
          id: `ai_${++draftSeq}`,
          key: f.key,
          label: f.label,
          type: f.type,
          desc: f.desc,
          sample_value: f.sample_value,
          detail: res.detail?.includes(f.key),
          checked: true,
        })),
      });
    },
    [lang],
  );

  const handleRunDemoPreset = (presetId: DemoPresetId) => {
    abortAiGeneration();
    setAiError(null);
    setAiGenerating(true);
    const existingKeys = rows.filter((r) => r.label.trim().length > 0).map((r) => r.key);
    demoTimerRef.current = window.setTimeout(() => {
      demoTimerRef.current = null;
      const res = buildDemoPresetResponse(presetId, lang, maxFields, existingKeys);
      populateAiDraftFromResponse(res, null);
      setAiGenerating(false);
    }, 360);
  };

  const handleGenerateSchema = async (recover = false) => {
    if (IS_DEMO_MODE) {
      onNotify(t("demo.toastSchemaGen"));
      onOpenLocalModal();
      return;
    }
    const trimmedPrompt = aiPrompt.trim();
    if (!recover && !sampleDocId && !trimmedPrompt) return;
    if (!recover && !onEnsureLlmConfigured()) return;

    abortAiGeneration();
    setAiError(null);
    setAiGenerating(true);

    const ctrl = new AbortController();
    aiAbortRef.current = ctrl;
    const existingKeys = rows.filter((r) => r.label.trim().length > 0).map((r) => r.key);

    try {
      if (modelAccess.enabled) {
        if (recover) {
          const result = await recoverDesign(session, modelAccess, ctrl.signal);
          if (!ctrl.signal.aborted) populateAiDraftFromResponse(result.draft, result.sample);
          return;
        }
        const sample = sampleDocs.find((d) => d.doc_id === sampleDocId);
        if (sampleDocId && !sample) throw new Error("REVISION_CONFLICT");
        const result = await generateDesign(
          session,
          modelAccess,
          {
            sample,
            area: selectedArea,
            lang,
            hint,
            prompt: trimmedPrompt,
            keys: existingKeys,
            max: maxFields,
          },
          ctrl.signal,
        );
        if (!ctrl.signal.aborted) {
          populateAiDraftFromResponse(result, sampleDocId || null);
          setRecoverable(true);
        }
        return;
      }
      const res = await generateSchema(
        {
          doc_id: sampleDocId || null,
          prompt: trimmedPrompt,
          lang,
          existing_keys: existingKeys,
          max_fields: maxFields,
          llm_config: llmConfig,
        },
        ctrl.signal,
      );
      if (ctrl.signal.aborted) return;
      populateAiDraftFromResponse(res, sampleDocId || null);
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof ApiError && e.code === "ABORTED") return;
      const message = modelAccess.enabled
        ? operationMessage(e, zh)
        : e instanceof ApiError
          ? err(e.code, e.message)
          : err("UNKNOWN");
      setAiError(message);
      onNotify(message);
    } finally {
      if (aiAbortRef.current === ctrl) {
        aiAbortRef.current = null;
        setAiGenerating(false);
      }
    }
  };

  const updateAiCandidate = (id: string, patch: Partial<AiCandidateRow>) => {
    setAiDraft((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) => (item.id === id ? { ...item, ...patch } : item)),
          }
        : null,
    );
  };

  const getSelectedAiCandidates = (): AiCandidateRow[] | null => {
    if (!aiDraft) return null;
    const selected = aiDraft.items
      .filter((item) => item.checked && item.label.trim().length > 0)
      .map((item) => ({ ...item, label: item.label.trim(), desc: item.desc.trim() }));
    if (selected.length === 0) {
      onNotify(t("schema.ai.minSelected"));
      return null;
    }
    return selected;
  };

  const resolveDraftTemplateNames = (draft: AiDraftState): { name: string; name_en: string } => {
    const edited = draft.editedName.trim();
    if (!edited) {
      return {
        name: draft.suggestedNameZh || "自定义提取模板",
        name_en: draft.suggestedNameEn || "Custom Template",
      };
    }
    if (edited === draft.initialShownName.trim()) {
      return {
        name: draft.suggestedNameZh || edited,
        name_en: draft.suggestedNameEn || edited,
      };
    }
    return { name: edited, name_en: edited };
  };

  // 落点 1：存为新模板（立即落盘创建独立自定义模板并切换为当前编辑 Tab）
  const handleSaveAiDraftAsNew = () => {
    if (!aiDraft) return;
    const selected = getSelectedAiCandidates();
    if (!selected) return;

    const usedKeys = new Set<string>();
    const fields: SchemaField[] = selected.map((item, idx) => ({
      key: normalizeSchemaFieldKey(item.key, usedKeys, idx + 1),
      label: item.label,
      type: item.type,
      desc: item.desc,
    }));

    const level = aiDraft.structure ?? "single";
    let schema: SchemaField[], row_schema: SchemaField[];
    try {
      const split = partitionDraft(
        selected.map((item, i) => ({ detail: item.detail, field: fields[i] })),
        level,
      );
      schema = split.schema.map((r) => r.field);
      row_schema = split.row_schema.map((r) => r.field);
    } catch {
      onNotify(zh ? "基本信息和明细各需保留至少一个字段。" : "Keep a field at both levels.");
      return;
    }
    const { name, name_en } = resolveDraftTemplateNames(aiDraft);
    const isCurrentBlankStaged = isCurrentStaged && rows.every((r) => r.label.trim().length === 0);

    const newId = isCurrentBlankStaged
      ? editingTemplateId
      : createCustomTemplateId(allTemplates.map((tpl) => tpl.id));

    const newTpl: TemplatePreset = {
      id: newId,
      name,
      name_en,
      schema,
      ...(v2 ? { row_schema, structure: level, default_method: "smart" as const, template_revision: 1 } : {}),
      builtin: false,
      created_at: new Date().toISOString(),
    };

    if (isCurrentBlankStaged) {
      setStagedTemplates((prev) => prev.filter((tpl) => tpl.id !== newId));
    }

    onCreateCustomTemplate(newTpl, aiDraft.sampleDocId);
    if (aiDraft.sampleDocId && modelAccess.enabled)
      setSavedDraft({ sample: aiDraft.sampleDocId, template: newTpl });
    setStructures((old) => ({ ...old, [newId]: level }));
    setRules((old) => ({ ...old, [newId]: settingsFor(newTpl, level) }));
    setDraftsByTpl((prev) => ({
      ...prev,
      [newTpl.id]: [...buildDraftRows(newTpl.schema, lang), ...buildDraftRows(row_schema, lang, true)],
    }));
    setDirtyMap((prev) => {
      const next = { ...prev };
      delete next[newTpl.id];
      return next;
    });
    setEditingTemplateId(newTpl.id);
    setAiDraft(null);
    setAiPanelOpen(false);
    onNotify(
      t("schema.ai.savedNewToast", {
        name: lang === "en" ? newTpl.name_en : newTpl.name,
        n: selected.length,
      }),
    );
  };

  // 落点 2：追加到当前模板（自动去重 key，写入草稿，点底部「应用 Schema」最终落盘）
  const handleAppendAiDraftToCurrent = () => {
    if (!editingTemplateId) return;
    const selected = getSelectedAiCandidates();
    if (!selected) return;

    if (
      aiDraft?.structure &&
      structure !== "master_detail" &&
      aiDraft.structure !== structure &&
      !window.confirm(
        zh
          ? "当前模板只有一个层级。将所选字段追加到该层级？"
          : "Append selected fields to the current template’s single level?",
      )
    )
      return;
    const nonBlankExisting = rows.filter((r) => r.label.trim().length > 0);
    const usedKeys = new Set<string>(nonBlankExisting.map((r) => r.key));
    const appendedRows: DraftRow[] = selected.map((item, idx) => ({
      id: `r_${++draftSeq}`,
      key: normalizeSchemaFieldKey(item.key, usedKeys, nonBlankExisting.length + idx + 1),
      label: item.label,
      type: item.type,
      desc: item.desc,
      detail: structure === "records" || (structure === "master_detail" && !!item.detail),
      origField: null,
    }));

    setDraftsByTpl((prev) => ({
      ...prev,
      [editingTemplateId]: [...nonBlankExisting, ...appendedRows],
    }));
    setDirtyMap((prev) => ({ ...prev, [editingTemplateId]: true }));
    setAiDraft(null);
    setAiPanelOpen(false);
    onNotify(t("schema.ai.appendedToast", { n: appendedRows.length }));
  };

  // 落点 3：替换当前模板字段（写入草稿，点底部「应用 Schema」最终落盘）
  const handleReplaceCurrentWithAiDraft = () => {
    if (!editingTemplateId || !aiDraft) return;
    const selected = getSelectedAiCandidates();
    if (!selected) return;

    const usedKeys = new Set<string>();
    const level = aiDraft.structure ?? "single";
    if (v2) {
      try {
        partitionDraft(selected, level);
      } catch {
        onNotify(zh ? "基本信息和明细各需保留至少一个字段。" : "Keep a field at both levels.");
        return;
      }
      if (
        (rules[editingTemplateId] ?? (currentTemplate && settingsFor(currentTemplate, structure)))?.regions
          .length &&
        !window.confirm(
          zh
            ? "替换字段将重置对应取值区域和校验规则。继续？"
            : "Replace fields and reset their regions and checks?",
        )
      )
        return;
      setStructures((old) => ({ ...old, [editingTemplateId]: level }));
      setRules((old) => ({
        ...old,
        [editingTemplateId]: { regions: [], row_key: [], checks: [], default_method: "smart" },
      }));
    }
    const replacedRows: DraftRow[] = selected.map((item, idx) => ({
      id: `r_${++draftSeq}`,
      key: normalizeSchemaFieldKey(item.key, usedKeys, idx + 1),
      label: item.label,
      type: item.type,
      desc: item.desc,
      detail: item.detail,
      origField: null,
    }));

    if (isCurrentStaged) {
      const { name, name_en } = resolveDraftTemplateNames(aiDraft);
      setStagedTemplates((prev) =>
        prev.map((tpl) => {
          if (tpl.id !== editingTemplateId) return tpl;
          if (!isGenericDefaultTemplateName(tpl.name) && !isGenericDefaultTemplateName(tpl.name_en)) {
            return tpl;
          }
          return { ...tpl, name, name_en };
        }),
      );
    }

    setDraftsByTpl((prev) => ({
      ...prev,
      [editingTemplateId]: replacedRows,
    }));
    setDirtyMap((prev) => ({ ...prev, [editingTemplateId]: true }));
    setAiDraft(null);
    setAiPanelOpen(false);
    onNotify(t("schema.ai.replacedToast", { n: replacedRows.length }));
  };

  const handleResetCurrent = () => {
    const tpl = templates.find((item) => item.id === editingTemplateId);
    if (!tpl || tpl.builtin === false) return;
    cancelDrag();
    onResetDefault(editingTemplateId);
    setDraftsByTpl((prev) => ({
      ...prev,
      [editingTemplateId]: buildDraftRows(tpl.schema, lang),
    }));
    setDirtyMap((prev) => {
      if (!prev[editingTemplateId]) return prev;
      const next = { ...prev };
      delete next[editingTemplateId];
      return next;
    });
  };

  const handleApply = () => {
    const stagedMap = new Map(stagedTemplates.map((tpl) => [tpl.id, tpl]));
    const targetIds = Array.from(
      new Set([
        ...Object.entries(dirtyMap)
          .filter(([, isDirty]) => isDirty)
          .map(([tplId]) => tplId),
        ...stagedTemplates.map((tpl) => tpl.id),
      ]),
    );

    if (targetIds.length === 0) {
      onClose();
      return;
    }

    const updates: Record<string, SchemaField[]> = {};
    const newlyCommittedTemplates: TemplatePreset[] = [];
    const modified: TemplatePreset[] = [];

    for (const tplId of targetIds) {
      const tplRows = draftsByTpl[tplId] ?? [];
      const cleaned = tplRows
        .map((r) => ({ ...r, label: r.label.trim(), desc: r.desc.trim() }))
        .filter((r) => r.label.length > 0);

      const stagedTpl = stagedMap.get(tplId);
      if (cleaned.length === 0) {
        if (stagedTpl && tplId !== editingTemplateId) {
          // 未使用的空白新建标签在切换编辑其他模板后静默丢弃
          continue;
        }
        setEditingTemplateId(tplId);
        onNotify(t("schema.minOne"));
        return;
      }

      const previous = allTemplates.find((t) => t.id === tplId);
      if (!previous) return;
      let next: TemplatePreset;
      try {
        next = buildTemplate(previous);
      } catch {
        setEditingTemplateId(tplId);
        onNotify(
          zh ? "请检查两层字段、行键、区域和合计规则。" : "Check levels, row keys, regions and total checks.",
        );
        return;
      }
      if (stagedTpl) newlyCommittedTemplates.push(next);
      else if (next.structure !== (previous.structure ?? "single")) {
        const count = docs.filter((d) => d.template_id === tplId).length;
        if (
          !window.confirm(
            zh
              ? "结构变更将另存新模板，原有 " + count + " 份文档和区域规则保持不变。继续？"
              : "Save the new structure as a copy? " +
                  count +
                  " linked documents and their rules will stay unchanged.",
          )
        )
          return;
        newlyCommittedTemplates.push({
          ...next,
          id: createCustomTemplateId(allTemplates.map((t) => t.id)),
          name: next.name + " 副本",
          name_en: next.name_en + " copy",
          builtin: false,
          template_revision: 1,
        });
      } else if (v2 && !previous.builtin) modified.push(next);
      else updates[tplId] = next.schema;
    }
    for (const tpl of modified) onApplyTemplate(tpl);
    for (const createdTpl of newlyCommittedTemplates) {
      onCreateCustomTemplate(createdTpl, null);
    }
    if (Object.keys(updates).length > 0) {
      onApply(updates);
    } else if (newlyCommittedTemplates.length > 0) {
      const last = newlyCommittedTemplates[newlyCommittedTemplates.length - 1];
      onNotify(
        t("schema.tpl.createdToast", {
          name: lang === "en" ? last.name_en : last.name,
          n: last.schema.length + (last.row_schema?.length ?? 0),
        }),
      );
    }
    onClose();
  };

  const renderTemplateTab = (tpl: TemplatePreset) => {
    const count = (draftsByTpl[tpl.id] ?? []).filter((r) => r.label.trim().length > 0).length;
    const isTabActive = tpl.id === editingTemplateId;
    const isDirty = Boolean(dirtyMap[tpl.id]);
    return (
      <button
        key={tpl.id}
        ref={(el) => {
          if (el) tabRefs.current.set(tpl.id, el);
          else tabRefs.current.delete(tpl.id);
        }}
        type="button"
        role="tab"
        aria-selected={isTabActive}
        className={`schema-tpl-tab${isTabActive ? " active" : ""}`}
        onClick={() => handleSwitchTab(tpl.id)}
      >
        <span className="schema-tpl-tab-label">{lang === "en" ? tpl.name_en : tpl.name}</span>
        <span className="schema-tpl-tab-count">{count}</span>
        {isDirty && (
          <span
            className="schema-tpl-unsaved"
            title={t("schema.unsavedHint")}
            aria-label={t("schema.unsavedHint")}
          />
        )}
      </button>
    );
  };

  const deleteConfirmDocCount = useMemo(() => {
    if (!confirmDeleteTpl || IS_DEMO_MODE) return 0;
    return docs.filter((d) => d.template_id === confirmDeleteTpl.id).length;
  }, [confirmDeleteTpl, docs]);

  const deleteFallbackTemplateName = useMemo(() => {
    if (!confirmDeleteTpl) return "";
    const fallback = templates.find((tpl) => tpl.id !== confirmDeleteTpl.id);
    if (!fallback) return "";
    return lang === "en" ? fallback.name_en : fallback.name;
  }, [confirmDeleteTpl, templates, lang]);

  const selectedAiCount = aiDraft
    ? aiDraft.items.filter((i) => i.checked && i.label.trim().length > 0).length
    : 0;
  const allAiChecked = Boolean(aiDraft && aiDraft.items.length > 0 && aiDraft.items.every((i) => i.checked));
  const canSubmitAiGenerate = IS_DEMO_MODE
    ? !aiGenerating
    : Boolean(sampleDocId || aiPrompt.trim()) && !aiGenerating;

  return (
    <>
      <ModalDialog
        open={open}
        title={t("schema.title")}
        width="min(760px, 95vw)"
        onClose={onClose}
        footer={
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="modal-foot-note">
                {hasAnyDirty ? t("schema.unsavedHint") : t("schema.typesHint")}
              </span>
              {isCurrentBuiltinCustomized && (
                <button type="button" className="btn btn-sm btn-ghost" onClick={handleResetCurrent}>
                  {t("schema.reset")}
                </button>
              )}
            </div>
            <div className="modal-foot-actions">
              <form method="dialog">
                <button type="submit" className="btn">
                  {t("modal.cancel")}
                </button>
              </form>
              <button type="button" className="btn btn-primary" onClick={handleApply}>
                {t("schema.apply")}
              </button>
            </div>
          </>
        }
      >
        {/* 横向滚动模板 Tab 栏：左侧内置模板 | 分隔线右侧自定义模板 | 末尾 + 新建模板 & 导入 JSON */}
        <div className="schema-tpl-bar">
          {allTemplates.length > 0 && (
            <div className="schema-tpl-tabs" role="tablist" aria-label={t("schema.tabsAria")}>
              {builtinTemplates.map(renderTemplateTab)}
              {builtinTemplates.length > 0 && customTemplates.length > 0 && (
                <span className="schema-tpl-divider" aria-hidden="true" />
              )}
              {customTemplates.map(renderTemplateTab)}
            </div>
          )}

          <div className="schema-tpl-bar-actions">
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              onChange={(e) => void handleImportFileChange(e)}
            />
            <button
              type="button"
              className="btn btn-sm schema-tpl-action-btn"
              title={t("schema.tpl.newTitle")}
              onClick={handleCreateBlankTemplate}
            >
              {t("schema.tpl.new")}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost schema-tpl-action-btn"
              title={t("schema.tpl.importTitle")}
              onClick={() => importInputRef.current?.click()}
            >
              {t("schema.tpl.import")}
            </button>
          </div>
        </div>

        {/* 选中自定义模板时展示：重命名、导出 JSON、删除模板 */}
        {isCurrentCustom && currentTemplate && (
          <div className="schema-custom-toolbar">
            <div className="schema-custom-toolbar-left">
              <span className="pill pill-violet">
                {currentTemplate.session_only
                  ? zh
                    ? "本次会话"
                    : "This session"
                  : t("schema.tpl.customBadge")}
              </span>
              {isRenaming ? (
                <div className="schema-rename-inline">
                  <input
                    ref={renameInputRef}
                    type="text"
                    className="modal-input schema-rename-input"
                    value={renameValue}
                    maxLength={60}
                    placeholder={t("schema.tpl.renamePlaceholder")}
                    aria-label={t("schema.tpl.renamePlaceholder")}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleCommitRename();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        setIsRenaming(false);
                      }
                    }}
                  />
                  <button type="button" className="btn btn-sm btn-primary" onClick={handleCommitRename}>
                    {t("schema.tpl.renameSave")}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setIsRenaming(false)}>
                    {t("modal.cancel")}
                  </button>
                </div>
              ) : (
                <strong className="schema-custom-name">
                  {lang === "en" ? currentTemplate.name_en : currentTemplate.name}
                </strong>
              )}
            </div>

            {!isRenaming && (
              <div className="schema-custom-toolbar-actions">
                <button type="button" className="btn btn-sm" onClick={handleStartRename}>
                  {t("schema.tpl.rename")}
                </button>
                <button type="button" className="btn btn-sm" onClick={handleExportTemplateJson}>
                  {t("schema.tpl.export")}
                </button>
                {!currentTemplate.session_only && (
                  <button
                    type="button"
                    className="btn btn-sm btn-cancel"
                    onClick={handleRequestDeleteTemplate}
                  >
                    {t("schema.tpl.delete")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* 可折叠「AI 生成字段」二合一面板（新建空白模板时默认展开） */}
        <details
          className="ai-gen-panel"
          open={aiPanelOpen}
          onToggle={(e) => setAiPanelOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary className="ai-gen-summary">
            <span className="ai-gen-summary-title">{t("schema.ai.title")}</span>
            <span className="ai-gen-summary-sub">{t("schema.ai.subtitle")}</span>
          </summary>

          <div className="ai-gen-body">
            {IS_DEMO_MODE && (
              <div className="ai-demo-preset-bar">
                <span className="ai-demo-preset-text">{t("schema.ai.demoBanner")}</span>
                <div className="ai-demo-preset-btns">
                  <button
                    type="button"
                    className="btn btn-sm btn-local-highlight"
                    disabled={aiGenerating}
                    onClick={() => handleRunDemoPreset("lease")}
                  >
                    {t("schema.ai.demoPresetLease")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-local-highlight"
                    disabled={aiGenerating}
                    onClick={() => handleRunDemoPreset("po")}
                  >
                    {t("schema.ai.demoPresetPo")}
                  </button>
                </div>
              </div>
            )}

            <div className={"ai-gen-top-row" + (modelAccess.enabled ? " with-structure" : "")}>
              <div className="form-field ai-gen-doc-field">
                <label htmlFor="cg-ai-sample-doc">{t("schema.ai.sampleDoc")}</label>
                <select
                  id="cg-ai-sample-doc"
                  className="modal-input"
                  value={sampleDocId}
                  disabled={aiGenerating}
                  onChange={(e) => setSampleDocId(e.target.value)}
                >
                  <option value="">{t("schema.ai.noSampleDoc")}</option>
                  {sampleDocs.map((d) => (
                    <option key={d.doc_id} value={d.doc_id}>
                      {t("schema.ai.docOption", { name: d.filename, n: d.page_count })}
                    </option>
                  ))}
                </select>
              </div>

              {modelAccess.enabled && (
                <div className="form-field">
                  <label htmlFor="design-structure">{zh ? "结果形式" : "Structure"}</label>
                  <select
                    id="design-structure"
                    className="modal-input"
                    value={hint}
                    disabled={aiGenerating}
                    onChange={(e) => setHint(e.target.value as Structure | "auto")}
                  >
                    <option value="auto">{zh ? "根据样本推荐" : "Suggest from sample"}</option>
                    {Object.entries(levelNames).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="form-field ai-gen-max-field">
                <label htmlFor="cg-ai-max-fields">{t("schema.ai.maxFields")}</label>
                <select
                  id="cg-ai-max-fields"
                  className="modal-input"
                  value={maxFields}
                  disabled={aiGenerating}
                  onChange={(e) => setMaxFields(Number(e.target.value))}
                >
                  {MAX_FIELD_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {t("schema.ai.maxFieldsOption", { n: opt })}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="form-field">
              <label htmlFor="cg-ai-prompt">{t("schema.ai.promptLabel")}</label>
              <textarea
                id="cg-ai-prompt"
                className="modal-input ai-prompt-textarea"
                rows={2}
                maxLength={2000}
                disabled={aiGenerating}
                value={aiPrompt}
                placeholder={t("schema.ai.promptPlaceholder")}
                onChange={(e) => setAiPrompt(e.target.value)}
              />
              <div className="ai-example-chips">
                <span className="ai-example-label">{t("schema.ai.examplesLabel")}</span>
                {(["lease", "po", "medical"] as const).map((presetKey) => (
                  <button
                    key={presetKey}
                    type="button"
                    className="ai-example-chip"
                    disabled={aiGenerating}
                    onClick={() => setAiPrompt(t(`schema.ai.example.${presetKey}.prompt`))}
                  >
                    {t(`schema.ai.example.${presetKey}.tag`)}
                  </button>
                ))}
              </div>
            </div>

            {modelAccess.enabled && (
              <div className="design-disclosure">
                <span>
                  {modelLabel(modelAccess.config) ||
                    (zh ? "生成前需配置模型" : "Set up a model before generating")}
                </span>
                <span>
                  {selectedArea
                    ? zh
                      ? "只发送第 " + selectedArea.page + " 页选区内的完整文字、位置和要求。"
                      : "Sends only complete selected blocks on page " +
                        selectedArea.page +
                        ", positions and instructions."
                    : sampleDocId
                      ? zh
                        ? "发送样本文字、位置和要求。"
                        : "Sends sample text, positions and instructions."
                      : zh
                        ? "只发送要求和字段键，不发送样本。"
                        : "Sends instructions and field keys without a sample."}
                  {zh ? " 请求可能计费。" : " Charges may apply."}
                </span>
                {recoverable && (
                  <button
                    className="inline-action"
                    type="button"
                    disabled={aiGenerating}
                    onClick={() => void handleGenerateSchema(true)}
                  >
                    {zh ? "找回上次草稿" : "Restore last draft"}
                  </button>
                )}
              </div>
            )}
            <div className="ai-gen-submit-row">
              {!IS_DEMO_MODE && !sampleDocId && !aiPrompt.trim() ? (
                <span className="ai-gen-hint">{t("schema.ai.needInputHint")}</span>
              ) : (
                <span />
              )}

              <div className="ai-gen-submit-actions">
                {aiGenerating ? (
                  <>
                    <span className="extract-progress-text">
                      <span className="spinner" aria-hidden="true" />
                      {t("schema.ai.generating")}
                    </span>
                    <button type="button" className="btn btn-sm btn-cancel" onClick={abortAiGeneration}>
                      {t("schema.ai.cancelBtn")}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={!canSubmitAiGenerate}
                    onClick={() => void handleGenerateSchema()}
                  >
                    {t("schema.ai.generateBtn")}
                  </button>
                )}
              </div>
            </div>

            {aiError && <div className="model-test-result error">{aiError}</div>}

            {/* AI 生成草稿预览区 */}
            {aiDraft && (
              <div className="ai-draft-box">
                <div className="ai-draft-header">
                  <div className="ai-draft-title-row">
                    <strong>{t("schema.ai.draftTitle")}</strong>
                    <span className="pill pill-info">
                      {t("schema.ai.draftMeta", { model: aiDraft.model, ms: aiDraft.generateMs })}
                    </span>
                  </div>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAiDraft(null)}>
                    {t("schema.ai.discard")}
                  </button>
                </div>

                {aiDraft.structure && (
                  <div className="design-summary">
                    <strong>{levelNames[aiDraft.structure]}</strong>
                    {aiDraft.estimate != null && (
                      <span>
                        {" "}
                        · {zh ? "预计 " + aiDraft.estimate + " 行" : "About " + aiDraft.estimate + " rows"}
                      </span>
                    )}
                    {aiDraft.reasons?.map((reason, i) => (
                      <p key={i}>{reason}</p>
                    ))}
                    {!!aiDraft.preview?.length && (
                      <details>
                        <summary>
                          {zh ? "查看样本值" : "View sample values"} · {aiDraft.preview.length}
                        </summary>
                        <div className="sample-scroll">
                          <table className="record-table">
                            <thead>
                              <tr>
                                {aiDraft.items
                                  .filter((item) => aiDraft.structure === "single" || item.detail)
                                  .map((item) => (
                                    <th key={item.key}>{item.label}</th>
                                  ))}
                              </tr>
                            </thead>
                            <tbody>
                              {aiDraft.preview.map((row, i) => (
                                <tr key={i}>
                                  {aiDraft.items
                                    .filter((item) => aiDraft.structure === "single" || item.detail)
                                    .map((item) => (
                                      <td key={item.key}>{row[item.key] ?? "—"}</td>
                                    ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </div>
                )}
                {aiDraft.warnings.map((w, idx) => (
                  <div key={`${w.code}-${idx}`} className="doc-warning">
                    {w.code === "FIELD_LIMIT"
                      ? zh
                        ? "已达到字段数上限，请手动补充其余字段。"
                        : "Field limit reached. Add missing fields manually."
                      : w.code === "STRUCTURE_UNCERTAIN"
                        ? zh
                          ? "结构待确认，请按样本核实。"
                          : "Check the structure against the sample."
                        : w.code === "SAMPLE_TRUNCATED"
                          ? zh
                            ? "仅使用部分样本，请核实表头和末行。"
                            : "Only part of the sample was used. Check the headings and last row."
                          : warn(w)}
                  </div>
                ))}

                <div className="ai-draft-meta-bar">
                  <div className="ai-draft-name-wrap">
                    <label htmlFor="cg-ai-draft-name" className="form-label">
                      {t("schema.ai.suggestedName")}
                    </label>
                    <input
                      id="cg-ai-draft-name"
                      type="text"
                      className="modal-input"
                      maxLength={60}
                      value={aiDraft.editedName}
                      onChange={(e) =>
                        setAiDraft((prev) => (prev ? { ...prev, editedName: e.target.value } : null))
                      }
                    />
                  </div>

                  <label className="check-row ai-select-all">
                    <input
                      type="checkbox"
                      checked={allAiChecked}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setAiDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                items: prev.items.map((item) => ({ ...item, checked })),
                              }
                            : null,
                        );
                      }}
                    />
                    <span>
                      {t("schema.ai.selectAll", {
                        selected: selectedAiCount,
                        total: aiDraft.items.length,
                      })}
                    </span>
                  </label>
                </div>

                <div className="ai-draft-list">
                  {aiDraft.items.map((item) => (
                    <div
                      key={item.id}
                      className={
                        "ai-draft-row" +
                        (aiDraft.structure === "master_detail" ? " with-level" : "") +
                        (item.checked ? "" : " is-unchecked")
                      }
                    >
                      <input
                        type="checkbox"
                        className="ai-draft-check"
                        checked={item.checked}
                        aria-label={item.label || t("schema.labelAria")}
                        onChange={(e) => updateAiCandidate(item.id, { checked: e.target.checked })}
                      />
                      <input
                        type="text"
                        className="modal-input"
                        value={item.label}
                        placeholder={t("schema.labelPlaceholder")}
                        aria-label={t("schema.labelAria")}
                        onChange={(e) => updateAiCandidate(item.id, { label: e.target.value })}
                      />
                      {aiDraft.structure === "master_detail" && (
                        <select
                          className="modal-input"
                          value={item.detail ? "row" : "main"}
                          aria-label={item.label + (zh ? "所属层级" : " level")}
                          onChange={(e) => updateAiCandidate(item.id, { detail: e.target.value === "row" })}
                        >
                          <option value="main">{zh ? "基本信息" : "Main"}</option>
                          <option value="row">{zh ? "明细" : "Detail"}</option>
                        </select>
                      )}
                      <select
                        className="modal-input"
                        value={item.type}
                        aria-label={t("schema.typeAria")}
                        onChange={(e) => updateAiCandidate(item.id, { type: e.target.value as FieldType })}
                      >
                        {FIELD_TYPES.map((ft) => (
                          <option key={ft} value={ft}>
                            {ft}
                          </option>
                        ))}
                      </select>
                      <div className="ai-draft-desc-cell">
                        <input
                          type="text"
                          className="modal-input"
                          value={item.desc}
                          placeholder={t("schema.descPlaceholder")}
                          aria-label={t("schema.descAria")}
                          onChange={(e) => updateAiCandidate(item.id, { desc: e.target.value })}
                        />
                        {item.sample_value && (
                          <span
                            className="ai-sample-pill"
                            title={`${t("schema.ai.samplePrefix")}${item.sample_value}`}
                          >
                            {t("schema.ai.samplePrefix")}
                            {item.sample_value}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="ai-draft-actions">
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={selectedAiCount === 0}
                    onClick={handleSaveAiDraftAsNew}
                  >
                    {t("schema.ai.saveAsNew")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={selectedAiCount === 0}
                    onClick={handleAppendAiDraftToCurrent}
                  >
                    {t("schema.ai.appendCurrent")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={selectedAiCount === 0}
                    onClick={handleReplaceCurrentWithAiDraft}
                  >
                    {t("schema.ai.replaceCurrent")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </details>

        {savedDraft?.template.id === editingTemplateId &&
          !dirtyMap[editingTemplateId] &&
          sampleDocs.some((d) => d.doc_id === savedDraft.sample) && (
            <div className="design-ready">
              <span>
                {zh ? "已保存模板，样本原有结果已保留。" : "Template saved. Existing results are unchanged."}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onPreview(savedDraft.sample, savedDraft.template)}
              >
                {zh ? "在样本上预览提取…" : "Preview on sample…"}
              </button>
            </div>
          )}
        {v2 && (
          <div className="structure-tools">
            <label>
              {zh ? "结果形式" : "Structure"}
              <select
                className="select-control select-compact"
                value={structure}
                onChange={(e) => selectStructure(e.target.value as Structure)}
              >
                <option value="single">{zh ? "一份一行" : "One per document"}</option>
                <option value="records">{zh ? "每条一行" : "One per record"}</option>
                <option value="master_detail">{zh ? "基本信息和明细" : "Main and details"}</option>
              </select>
            </label>
            {structure === "master_detail" && (
              <span>{zh ? "每层至少一个字段" : "Add at least one field to each level"}</span>
            )}
          </div>
        )}
        {v2 && currentTemplate && (
          <TemplateRules
            key={editingTemplateId}
            structure={structure}
            rows={rows}
            value={rules[editingTemplateId] ?? settingsFor(currentTemplate, structure)}
            change={(value) => {
              setRules((prev) => ({ ...prev, [editingTemplateId]: value }));
              setDirtyMap((prev) => ({ ...prev, [editingTemplateId]: true }));
            }}
          />
        )}
        <p className="modal-desc">{t("schema.desc")}</p>
        <div ref={listRef} className={`schema-editor-list${dragState ? " is-reordering" : ""}`}>
          {rows.map((row, index) => {
            const isDragging = dragState?.id === row.id;
            let translateY = 0;
            if (dragState) {
              if (isDragging) {
                translateY = dragState.offsetY;
              } else if (dragState.fromIndex < dragState.toIndex) {
                if (index > dragState.fromIndex && index <= dragState.toIndex) {
                  translateY = -dragState.stepY;
                }
              } else if (dragState.fromIndex > dragState.toIndex) {
                if (index >= dragState.toIndex && index < dragState.fromIndex) {
                  translateY = dragState.stepY;
                }
              }
            }
            const dragLabel = row.label.trim() || t("schema.dragFallbackLabel");
            const rowClass = [
              "schema-edit-row",
              v2 ? "v2-row" : "",
              structure === "master_detail" ? "with-level" : "",
              isDragging ? "is-dragging" : dragState ? "is-drag-shift" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <div
                key={row.id}
                className={rowClass}
                style={translateY !== 0 ? { transform: `translateY(${translateY}px)` } : undefined}
              >
                <button
                  ref={(el) => {
                    if (el) handleRefs.current.set(row.id, el);
                    else handleRefs.current.delete(row.id);
                  }}
                  type="button"
                  className="schema-drag-handle"
                  disabled={rows.length <= 1}
                  title={t("schema.dragTitle")}
                  aria-label={t("schema.dragAria", { label: dragLabel })}
                  onPointerDown={(e) => handleDragPointerDown(e, row.id, index)}
                  onPointerMove={handleDragPointerMove}
                  onPointerUp={(e) => finishDrag(e.pointerId, true)}
                  onPointerCancel={(e) => finishDrag(e.pointerId, false)}
                  onLostPointerCapture={(e) => finishDrag(e.pointerId, false)}
                  onKeyDown={(e) => handleDragKeyDown(e, row.id, index)}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <circle cx="5.5" cy="3.5" r="1.3" />
                    <circle cx="10.5" cy="3.5" r="1.3" />
                    <circle cx="5.5" cy="8" r="1.3" />
                    <circle cx="10.5" cy="8" r="1.3" />
                    <circle cx="5.5" cy="12.5" r="1.3" />
                    <circle cx="10.5" cy="12.5" r="1.3" />
                  </svg>
                </button>
                {structure === "master_detail" && (
                  <select
                    className="select-control select-compact"
                    aria-label={zh ? "所属层级" : "Field level"}
                    value={row.detail ? "detail" : "main"}
                    onChange={(e) => updateRow(row.id, { detail: e.target.value === "detail" })}
                  >
                    <option value="main">{zh ? "基本" : "Main"}</option>
                    <option value="detail">{zh ? "明细" : "Detail"}</option>
                  </select>
                )}
                <input
                  ref={(el) => {
                    if (el) labelInputRefs.current.set(row.id, el);
                    else labelInputRefs.current.delete(row.id);
                  }}
                  className="modal-input"
                  type="text"
                  value={row.label}
                  placeholder={t("schema.labelPlaceholder")}
                  aria-label={t("schema.labelAria")}
                  onChange={(e) => updateRow(row.id, { label: e.target.value })}
                />
                <select
                  className="modal-input"
                  value={row.type}
                  aria-label={t("schema.typeAria")}
                  onChange={(e) => updateRow(row.id, { type: e.target.value as FieldType })}
                >
                  {FIELD_TYPES.map((ft) => (
                    <option key={ft} value={ft}>
                      {ft}
                    </option>
                  ))}
                </select>
                <input
                  className="modal-input"
                  type="text"
                  value={row.desc}
                  placeholder={t("schema.descPlaceholder")}
                  aria-label={t("schema.descAria")}
                  onChange={(e) => updateRow(row.id, { desc: e.target.value })}
                />
                {v2 && (
                  <label className="required-toggle">
                    <input
                      type="checkbox"
                      checked={!!row.required}
                      onChange={(e) => updateRow(row.id, { required: e.target.checked })}
                    />
                    {zh ? "必填" : "Required"}
                  </label>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  title={t("schema.remove")}
                  aria-label={t("schema.remove")}
                  onClick={() => removeRow(row.id)}
                >
                  <Icon name="close" />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={addRow}>
          {t("schema.add")}
        </button>
      </ModalDialog>

      {/* 删除自定义模板二次确认弹窗（支持被文档引用时安全回退说明） */}
      <ModalDialog
        open={Boolean(confirmDeleteTpl)}
        title={t("schema.tpl.deleteConfirmTitle")}
        width="min(460px, 92vw)"
        onClose={() => setConfirmDeleteTpl(null)}
        footer={
          <div className="modal-foot-actions">
            <button type="button" className="btn" onClick={() => setConfirmDeleteTpl(null)}>
              {t("modal.cancel")}
            </button>
            <button type="button" className="btn btn-cancel" onClick={handleConfirmDeleteTemplate}>
              {t("schema.tpl.deleteConfirmBtn")}
            </button>
          </div>
        }
      >
        <p className="modal-desc">
          {confirmDeleteTpl
            ? deleteConfirmDocCount > 0
              ? v2
                ? zh
                  ? "删除模板后，" + deleteConfirmDocCount + " 份文档将保留原模板快照和校对结果。"
                  : "Delete template and keep snapshots for " + deleteConfirmDocCount + " linked documents?"
                : t("schema.tpl.deleteConfirmWithDocs", {
                    name: lang === "en" ? confirmDeleteTpl.name_en : confirmDeleteTpl.name,
                    n: deleteConfirmDocCount,
                    fallback: deleteFallbackTemplateName,
                  })
              : t("schema.tpl.deleteConfirmDesc", {
                  name: lang === "en" ? confirmDeleteTpl.name_en : confirmDeleteTpl.name,
                })
            : ""}
        </p>
      </ModalDialog>
    </>
  );
}
