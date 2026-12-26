import type { BBox, Block, DocState, DocStatus, ExtractedFieldPayload, FieldResult, FieldType, Lang, LLMConfig, LLMProfilesStore, LLMProviderId, SchemaField, TemplatePreset, Warning } from "./types";

export const LLM_CONFIG_STORAGE_KEY = "citegrid_llm_config";
export const LLM_PROFILES_STORAGE_KEY = "citegrid_llm_profiles";
export const CUSTOM_SCHEMAS_STORAGE_KEY = "citegrid_custom_schemas";
export const CUSTOM_TEMPLATES_STORAGE_KEY = "citegrid_custom_templates";
export const ACTIVE_TEMPLATE_STORAGE_KEY = "citegrid_active_template";
export const SESSION_DOCS_STORAGE_KEY = "citegrid_session_docs";

export const BUILTIN_TEMPLATE_IDS = new Set<string>(["invoice", "paper", "resume"]);
export const SCHEMA_EXPORT_FORMAT = "citegrid-schema" as const;
export const SCHEMA_EXPORT_VERSION = 1 as const;
const MAX_FIELD_KEY_LEN = 40;

export const LLM_PROVIDER_IDS: readonly LLMProviderId[] = [
  "ollama",
  "deepseek",
  "openai",
  "gemini",
  "custom",
];

const VALID_FIELD_TYPES = new Set<FieldType>(["String", "Number", "Date", "List"]);
const VALID_DOC_STATUSES = new Set<DocStatus>(["parsing", "parsed", "extracting", "extracted", "error"]);

export interface PersistedDocSnapshot {
  doc_id: string;
  filename: string;
  template_id?: string;
  status: DocStatus;
  error?: string;
  fields: Record<string, FieldResult>;
  verified: boolean;
  warnings: Warning[];
}

export interface SessionDocsSnapshot {
  version: 1;
  session_id: string;
  active_template_id: string;
  active_doc_id: string | null;
  docs: PersistedDocSnapshot[];
}

function isValidSchemaField(value: unknown): value is SchemaField {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.key === "string" &&
    item.key.trim().length > 0 &&
    typeof item.label === "string" &&
    item.label.trim().length > 0 &&
    typeof item.type === "string" &&
    VALID_FIELD_TYPES.has(item.type as FieldType) &&
    typeof item.desc === "string"
  );
}

/** 从 localStorage 读取用户自定义 Schema（含新增/修改/拖动顺序），按模板 id 隔离。 */
export function loadCustomSchemas(): Record<string, SchemaField[]> {
  try {
    const raw = localStorage.getItem(CUSTOM_SCHEMAS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { version?: unknown; schemas?: unknown };
    if (!parsed || parsed.version !== 1 || !parsed.schemas || typeof parsed.schemas !== "object") {
      return {};
    }
    const result: Record<string, SchemaField[]> = {};
    for (const [tplId, list] of Object.entries(parsed.schemas as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const valid = list.filter(isValidSchemaField);
      if (valid.length > 0) result[tplId] = valid;
    }
    return result;
  } catch {
    return {};
  }
}

/** 将用户自定义 Schema 保存到 localStorage；为空时清理键。 */
export function saveCustomSchemas(schemas: Record<string, SchemaField[]>): void {
  try {
    if (Object.keys(schemas).length === 0) {
      localStorage.removeItem(CUSTOM_SCHEMAS_STORAGE_KEY);
      return;
    }
    localStorage.setItem(CUSTOM_SCHEMAS_STORAGE_KEY, JSON.stringify({ version: 1, schemas }));
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
}

/**
 * 归一化字段 key（对齐后端 schema_generator.py：小写 snake_case、最长 40 字符、自动补前缀与去重后缀）。
 */
export function normalizeSchemaFieldKey(
  rawKey: string,
  usedKeys: Set<string>,
  fallbackIndex = 1,
): string {
  let cleaned = String(rawKey ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");

  if (!cleaned) {
    cleaned = `field_${fallbackIndex}`;
  } else if (!/^[a-z]/.test(cleaned)) {
    cleaned = `field_${cleaned}`;
  }

  let baseKey = cleaned.slice(0, MAX_FIELD_KEY_LEN).replace(/_+$/g, "");
  if (!baseKey) {
    baseKey = `field_${fallbackIndex}`.slice(0, MAX_FIELD_KEY_LEN);
  }

  if (!usedKeys.has(baseKey)) {
    usedKeys.add(baseKey);
    return baseKey;
  }

  let counter = 2;
  while (true) {
    const suffix = `_${counter}`;
    const stemMaxLen = Math.max(1, MAX_FIELD_KEY_LEN - suffix.length);
    const stem = baseKey.slice(0, stemMaxLen).replace(/_+$/g, "") || "field";
    const candidate = `${stem}${suffix}`;
    if (!usedKeys.has(candidate)) {
      usedKeys.add(candidate);
      return candidate;
    }
    counter += 1;
  }
}

/** 生成不与内置或现有模板冲突的自定义模板 ID。 */
export function createCustomTemplateId(existingIds?: Iterable<string>): string {
  const taken = new Set<string>(BUILTIN_TEMPLATE_IDS);
  if (existingIds) {
    for (const id of existingIds) taken.add(id);
  }
  let candidate = `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  let seq = 1;
  while (taken.has(candidate)) {
    candidate = `tpl_${Date.now().toString(36)}_${seq++}`;
  }
  return candidate;
}

function sanitizeCustomSchemaFieldList(list: unknown[]): SchemaField[] {
  const usedKeys = new Set<string>();
  const valid: SchemaField[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!isValidSchemaField(item)) continue;
    const key = normalizeSchemaFieldKey(item.key, usedKeys, valid.length + 1);
    const field: SchemaField = {
      key,
      label: item.label.trim(),
      type: item.type,
      desc: item.desc.trim(),
    };
    if (typeof item.label_en === "string" && item.label_en.trim()) {
      field.label_en = item.label_en.trim();
    }
    if (typeof item.desc_en === "string" && item.desc_en.trim()) {
      field.desc_en = item.desc_en.trim();
    }
    valid.push(field);
  }
  return valid;
}

/** 从 localStorage 同步读取用户自定义模板列表（仅含 builtin: false），损坏时安全回退为空数组。 */
export function loadCustomTemplates(): TemplatePreset[] {
  try {
    const raw = localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { version?: unknown; templates?: unknown };
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.templates)) {
      return [];
    }
    const seenIds = new Set<string>(BUILTIN_TEMPLATE_IDS);
    const result: TemplatePreset[] = [];
    for (const entry of parsed.templates) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const rawId = typeof item.id === "string" ? item.id.trim() : "";
      if (!rawId || seenIds.has(rawId)) continue;
      const rawName = typeof item.name === "string" ? item.name.trim() : "";
      const rawNameEn = typeof item.name_en === "string" ? item.name_en.trim() : "";
      const name = rawName || rawNameEn;
      const nameEn = rawNameEn || rawName;
      if (!name || !Array.isArray(item.schema)) continue;
      const schema = sanitizeCustomSchemaFieldList(item.schema);
      if (schema.length === 0) continue;
      seenIds.add(rawId);
      const createdAt =
        typeof item.created_at === "string" && item.created_at.trim()
          ? item.created_at.trim()
          : new Date().toISOString();
      result.push({
        id: rawId,
        name,
        name_en: nameEn,
        schema,
        builtin: false,
        created_at: createdAt,
      });
    }
    return result;
  } catch {
    return [];
  }
}

/** 将用户自定义模板列表持久化到 localStorage（仅存 builtin: false 项；为空时清理键）。 */
export function saveCustomTemplates(templates: TemplatePreset[]): void {
  try {
    const customOnly = templates
      .filter((tpl) => tpl.builtin === false && !BUILTIN_TEMPLATE_IDS.has(tpl.id))
      .map<TemplatePreset>((tpl) => ({
        id: tpl.id,
        name: tpl.name.trim() || tpl.name_en.trim(),
        name_en: tpl.name_en.trim() || tpl.name.trim(),
        schema: tpl.schema,
        builtin: false,
        created_at: tpl.created_at || new Date().toISOString(),
      }))
      .filter((tpl) => tpl.name.length > 0 && tpl.schema.length > 0);

    if (customOnly.length === 0) {
      localStorage.removeItem(CUSTOM_TEMPLATES_STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      CUSTOM_TEMPLATES_STORAGE_KEY,
      JSON.stringify({ version: 1, templates: customOnly }),
    );
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
}

/** 读取上次激活的模板 ID（用于在无会话文档快照时刷新仍保持选中自定义模板）。 */
export function loadActiveTemplateId(): string {
  try {
    return localStorage.getItem(ACTIVE_TEMPLATE_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

/** 保存当前激活的模板 ID。 */
export function saveActiveTemplateId(templateId: string): void {
  try {
    const trimmed = templateId.trim();
    if (!trimmed) {
      localStorage.removeItem(ACTIVE_TEMPLATE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(ACTIVE_TEMPLATE_STORAGE_KEY, trimmed);
  } catch {
    /* ignore */
  }
}

export interface CiteGridSchemaExportFile {
  format: typeof SCHEMA_EXPORT_FORMAT;
  version: typeof SCHEMA_EXPORT_VERSION;
  template: {
    name: string;
    name_en: string;
    schema: SchemaField[];
  };
}

export type SchemaImportErrorCode =
  | "INVALID_JSON"
  | "INVALID_FORMAT"
  | "EMPTY_NAME"
  | "EMPTY_SCHEMA"
  | "INVALID_FIELD";

export class SchemaImportError extends Error {
  code: SchemaImportErrorCode;
  constructor(code: SchemaImportErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

/** 序列化单套模板为 `.citegrid-schema.json` 导出内容与安全文件名（PRD §3.3）。 */
export function serializeTemplateExport(
  template: Pick<TemplatePreset, "name" | "name_en" | "schema">,
): { content: string; filename: string } {
  const name = template.name.trim() || template.name_en.trim() || "Custom Template";
  const nameEn = template.name_en.trim() || name;
  const cleanSchema: SchemaField[] = template.schema.map((f) => {
    const item: SchemaField = {
      key: f.key,
      label: f.label.trim(),
      type: f.type,
      desc: f.desc.trim(),
    };
    if (f.label_en && f.label_en.trim()) item.label_en = f.label_en.trim();
    if (f.desc_en && f.desc_en.trim()) item.desc_en = f.desc_en.trim();
    return item;
  });

  const payload: CiteGridSchemaExportFile = {
    format: SCHEMA_EXPORT_FORMAT,
    version: SCHEMA_EXPORT_VERSION,
    template: {
      name,
      name_en: nameEn,
      schema: cleanSchema,
    },
  };

  const safeSlug =
    name
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "template";

  return {
    content: JSON.stringify(payload, null, 2),
    filename: `${safeSlug}.citegrid-schema.json`,
  };
}

/** 解析并严格校验 `.citegrid-schema.json` 单套模板导入内容，产出全新自定义 TemplatePreset。 */
export function parseTemplateImport(
  rawText: string,
  existingIds?: Iterable<string>,
): TemplatePreset {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new SchemaImportError("INVALID_JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SchemaImportError("INVALID_FORMAT");
  }
  const root = parsed as Record<string, unknown>;
  if (
    root.format !== SCHEMA_EXPORT_FORMAT ||
    root.version !== SCHEMA_EXPORT_VERSION ||
    !root.template ||
    typeof root.template !== "object" ||
    Array.isArray(root.template)
  ) {
    throw new SchemaImportError("INVALID_FORMAT");
  }

  const tpl = root.template as Record<string, unknown>;
  const rawName = typeof tpl.name === "string" ? tpl.name.trim().slice(0, 60) : "";
  const rawNameEn = typeof tpl.name_en === "string" ? tpl.name_en.trim().slice(0, 80) : "";
  const name = rawName || rawNameEn;
  const nameEn = rawNameEn || rawName;
  if (!name) {
    throw new SchemaImportError("EMPTY_NAME");
  }

  if (!Array.isArray(tpl.schema) || tpl.schema.length === 0) {
    throw new SchemaImportError("EMPTY_SCHEMA");
  }

  const usedKeys = new Set<string>();
  const schema: SchemaField[] = [];
  for (let i = 0; i < tpl.schema.length; i += 1) {
    const entry = tpl.schema[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new SchemaImportError("INVALID_FIELD");
    }
    const item = entry as Record<string, unknown>;
    if (typeof item.key !== "string" || !item.key.trim()) {
      throw new SchemaImportError("INVALID_FIELD");
    }
    if (typeof item.label !== "string" || !item.label.trim()) {
      throw new SchemaImportError("INVALID_FIELD");
    }
    if (typeof item.type !== "string" || !VALID_FIELD_TYPES.has(item.type as FieldType)) {
      throw new SchemaImportError("INVALID_FIELD");
    }
    if (item.desc !== undefined && typeof item.desc !== "string") {
      throw new SchemaImportError("INVALID_FIELD");
    }
    if (item.label_en !== undefined && item.label_en !== null && typeof item.label_en !== "string") {
      throw new SchemaImportError("INVALID_FIELD");
    }
    if (item.desc_en !== undefined && item.desc_en !== null && typeof item.desc_en !== "string") {
      throw new SchemaImportError("INVALID_FIELD");
    }

    const key = normalizeSchemaFieldKey(item.key, usedKeys, i + 1);
    const field: SchemaField = {
      key,
      label: item.label.trim(),
      type: item.type as FieldType,
      desc: typeof item.desc === "string" ? item.desc.trim() : "",
    };
    if (typeof item.label_en === "string" && item.label_en.trim()) {
      field.label_en = item.label_en.trim();
    }
    if (typeof item.desc_en === "string" && item.desc_en.trim()) {
      field.desc_en = item.desc_en.trim();
    }
    schema.push(field);
  }

  return {
    id: createCustomTemplateId(existingIds),
    name,
    name_en: nameEn,
    schema,
    builtin: false,
    created_at: new Date().toISOString(),
  };
}

/** 从 localStorage 读取当前后端运行周期的轻量文档快照（不含 pages/blocks）。 */
export function loadSessionSnapshot(): SessionDocsSnapshot | null {
  try {
    const raw = localStorage.getItem(SESSION_DOCS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionDocsSnapshot>;
    if (!parsed || parsed.version !== 1 || typeof parsed.session_id !== "string" || !Array.isArray(parsed.docs)) {
      return null;
    }
    const docs: PersistedDocSnapshot[] = [];
    for (const item of parsed.docs) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.doc_id !== "string" || !item.doc_id || item.doc_id.startsWith("local_")) continue;
      if (typeof item.filename !== "string") continue;
      const status = typeof item.status === "string" && VALID_DOC_STATUSES.has(item.status as DocStatus)
        ? (item.status as DocStatus)
        : "parsed";
      docs.push({
        doc_id: item.doc_id,
        filename: item.filename,
        template_id: typeof item.template_id === "string" && item.template_id.trim() ? item.template_id : undefined,
        status,
        error: typeof item.error === "string" ? item.error : undefined,
        fields: item.fields && typeof item.fields === "object" ? item.fields : {},
        verified: Boolean(item.verified),
        warnings: Array.isArray(item.warnings) ? item.warnings : [],
      });
    }
    return {
      version: 1,
      session_id: parsed.session_id,
      active_template_id: typeof parsed.active_template_id === "string" ? parsed.active_template_id : "",
      active_doc_id: typeof parsed.active_doc_id === "string" ? parsed.active_doc_id : null,
      docs,
    };
  } catch {
    return null;
  }
}

/** 保存当前后端运行周期的轻量文档快照（不含 pages/blocks，仅存状态与校对字段）。 */
export function saveSessionSnapshot(
  sessionId: string,
  activeTemplateId: string,
  activeDocId: string | null,
  docs: DocState[],
  pendingRecovery: PersistedDocSnapshot[] = [],
): void {
  try {
    const persisted = docs
      .filter((d) => !d.doc_id.startsWith("local_") && d.status !== "parsing")
      .map<PersistedDocSnapshot>((d) => ({
        doc_id: d.doc_id,
        filename: d.filename,
        template_id: d.template_id,
        status: d.status === "extracting"
          ? (Object.keys(d.fields).length > 0 ? "extracted" : "parsed")
          : d.status,
        error: d.error,
        fields: d.fields,
        verified: d.verified,
        warnings: d.warnings.filter((w) => w.code !== "NO_TEXT_LAYER"),
      }));

    persisted.push(...pendingRecovery);
    if (persisted.length === 0) {
      localStorage.removeItem(SESSION_DOCS_STORAGE_KEY);
      return;
    }

    const payload: SessionDocsSnapshot = {
      version: 1,
      session_id: sessionId,
      active_template_id: activeTemplateId,
      active_doc_id: activeDocId && persisted.some((d) => d.doc_id === activeDocId)
        ? activeDocId
        : persisted[0].doc_id,
      docs: persisted,
    };
    localStorage.setItem(SESSION_DOCS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* localStorage 不可用或空间不足时静默忽略 */
  }
}

/** 清理已失效的会话文档快照。 */
export function clearSessionSnapshot(): void {
  try {
    localStorage.removeItem(SESSION_DOCS_STORAGE_KEY);
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
}

/** 合并解析警告与提取警告，按 code + pages 去重。 */
export function mergeWarnings(base: Warning[], extra: Warning[]): Warning[] {
  const seen = new Set<string>();
  const merged: Warning[] = [];
  for (const w of [...base, ...extra]) {
    if (!w || typeof w.code !== "string") continue;
    const key = `${w.code}:${(w.pages ?? []).join(",")}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(w);
    }
  }
  return merged;
}

const TEMPLATE_KEYWORDS: Record<
  string,
  { strong: string[]; medium: string[]; filename: string[] }
> = {
  invoice: {
    strong: [
      "发票号码",
      "价税合计",
      "纳税人识别号",
      "统一社会信用代码",
      "电子发票",
      "增值税",
      "invoice no",
      "invoice number",
      "total due",
      "bill to",
      "tax invoice",
      "sales tax",
    ],
    medium: [
      "开票日期",
      "购买方",
      "销售方",
      "开票人",
      "税额",
      "税率",
      "tax id",
      "ein:",
      "subtotal",
      "due date",
      "purchase order",
      "amount due",
    ],
    filename: ["发票", "invoice", "inv-", "inv_", "receipt", "收据"],
  },
  paper: {
    strong: [
      "arxiv:",
      "abstract",
      "references",
      "introduction",
      "methodology",
      "related work",
      "参考文献",
      "摘要",
      "关键词",
      "doi:",
    ],
    medium: [
      "conclusion",
      "experiments",
      "evaluation",
      "benchmark",
      "dataset",
      "table 1",
      "figure 1",
      "proceedings",
      "ieee",
      "acm",
      "引言",
      "实验",
      "实验结果",
    ],
    filename: ["paper", "arxiv", "preprint", "论文"],
  },
  resume: {
    strong: [
      "个人简历",
      "求职意向",
      "应聘岗位",
      "工作经历",
      "工作经验",
      "教育背景",
      "教育经历",
      "期望薪资",
      "curriculum vitae",
      "work experience",
      "professional summary",
      "technical skills",
    ],
    medium: [
      "候选人",
      "项目经历",
      "自我评价",
      "最高学历",
      "核心技能",
      "核心技术栈",
      "github.com/",
      "linkedin.com/",
      "education",
      "experience",
      "skills",
      "resume",
    ],
    filename: ["简历", "resume", "cv_", "cv-", "_cv", "-cv"],
  },
};

/**
 * 基于本地关键词规则零成本预判 PDF 所属模板（仅在置信度充足且领先次优时返回，否则返回 null）。
 */
export function detectTemplateId(
  blocks: Block[],
  filename: string,
  templates: TemplatePreset[],
): string | null {
  if (templates.length === 0) return null;
  const available = new Set(templates.map((tpl) => tpl.id));
  const sampleText = blocks
    .slice(0, 120)
    .map((b) => b.text)
    .join("\n")
    .toLowerCase();
  const lowerName = filename.toLowerCase();

  let bestId: string | null = null;
  let bestScore = 0;
  let secondScore = 0;

  for (const [tplId, rules] of Object.entries(TEMPLATE_KEYWORDS)) {
    if (!available.has(tplId)) continue;
    let score = 0;
    for (const kw of rules.strong) {
      if (sampleText.includes(kw)) score += 3;
    }
    for (const kw of rules.medium) {
      if (sampleText.includes(kw)) score += 2;
    }
    for (const kw of rules.filename) {
      if (lowerName.includes(kw)) score += 3;
    }
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestId = tplId;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }

  return bestId && bestScore >= 3 && bestScore > secondScore ? bestId : null;
}

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  base_url: "http://localhost:11434/v1",
  model: "qwen2.5:14b",
  api_key: "",
};

const VALID_PROVIDER_IDS = new Set<LLMProviderId>(LLM_PROVIDER_IDS);

/** 根据 API Base URL 归类到固定 5 个槽位之一（用于旧配置迁移与标签显示）。 */
export function inferProviderId(baseUrl: string): LLMProviderId {
  const lower = baseUrl.trim().toLowerCase();
  if (!lower || lower.includes("localhost") || lower.includes("127.0.0.1") || lower.includes("11434")) {
    return "ollama";
  }
  if (lower.includes("deepseek")) return "deepseek";
  if (lower.includes("generativelanguage.googleapis.com") || lower.includes("gemini")) return "gemini";
  if (lower.includes("openai.com")) return "openai";
  return "custom";
}

/** 校验 URL 是否为合法的 http/https 地址。 */
export function isValidHttpUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** 判断指定槽位是否已满足保存/启用所需的必填项（仅 Ollama 允许 API Key 留空）。 */
export function isProfileConfigured(provider: LLMProviderId, config?: LLMConfig | null): boolean {
  if (!config) return false;
  if (!isValidHttpUrl(config.base_url)) return false;
  if (!config.model.trim()) return false;
  if (provider !== "ollama" && !config.api_key.trim()) return false;
  return true;
}

function normalizeLlmConfig(raw: unknown): LLMConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.base_url !== "string" || typeof obj.model !== "string") return null;
  return {
    base_url: obj.base_url.trim(),
    model: obj.model.trim(),
    api_key: typeof obj.api_key === "string" ? obj.api_key : "",
  };
}

/** 读取 5 槽位模型配置档案；若首次升级，自动从旧版 `citegrid_llm_config` 无损迁移。 */
export function loadLlmProfilesStore(): LLMProfilesStore {
  try {
    const rawProfiles = localStorage.getItem(LLM_PROFILES_STORAGE_KEY);
    if (rawProfiles) {
      const parsed = JSON.parse(rawProfiles) as Partial<LLMProfilesStore>;
      if (parsed && parsed.version === 1 && parsed.profiles && typeof parsed.profiles === "object") {
        const profiles: Partial<Record<LLMProviderId, LLMConfig>> = {};
        for (const id of LLM_PROVIDER_IDS) {
          const item = normalizeLlmConfig((parsed.profiles as Record<string, unknown>)[id]);
          if (item && isProfileConfigured(id, item)) {
            profiles[id] = item;
          }
        }
        const activeCandidate =
          typeof parsed.active_provider === "string" && VALID_PROVIDER_IDS.has(parsed.active_provider as LLMProviderId)
            ? (parsed.active_provider as LLMProviderId)
            : "ollama";
        const firstConfigured = LLM_PROVIDER_IDS.find((id) => profiles[id]);
        const activeProvider = profiles[activeCandidate] ? activeCandidate : (firstConfigured ?? activeCandidate);
        return { version: 1, active_provider: activeProvider, profiles };
      }
    }
  } catch {
    /* ignore */
  }

  // 无损迁移旧版单槽位配置
  try {
    const rawLegacy = localStorage.getItem(LLM_CONFIG_STORAGE_KEY);
    if (rawLegacy) {
      const legacy = normalizeLlmConfig(JSON.parse(rawLegacy));
      if (legacy) {
        const provider = inferProviderId(legacy.base_url);
        if (isProfileConfigured(provider, legacy)) {
          return {
            version: 1,
            active_provider: provider,
            profiles: { [provider]: legacy },
          };
        }
      }
    }
  } catch {
    /* ignore */
  }

  return { version: 1, active_provider: "ollama", profiles: {} };
}

/** 持久化 5 槽位模型档案，并同步写入旧键 `citegrid_llm_config` 保持兼容。 */
export function saveLlmProfilesStore(store: LLMProfilesStore): void {
  try {
    localStorage.setItem(LLM_PROFILES_STORAGE_KEY, JSON.stringify(store));
    const active = store.profiles[store.active_provider];
    if (active && isProfileConfigured(store.active_provider, active)) {
      saveLlmConfig(active);
    }
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
}

export function hasActiveLlmConfig(store: LLMProfilesStore): boolean {
  return isProfileConfigured(store.active_provider, store.profiles[store.active_provider]);
}

export function getActiveLlmConfig(store: LLMProfilesStore): LLMConfig {
  const active = store.profiles[store.active_provider];
  if (active && isProfileConfigured(store.active_provider, active)) {
    return active;
  }
  return DEFAULT_LLM_CONFIG;
}

/** 从 localStorage 读取模型配置（仅存浏览器本地，不落后端盘）。 */
export function loadLlmConfig(): LLMConfig {
  try {
    const raw = localStorage.getItem(LLM_CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_LLM_CONFIG;
    const parsed = JSON.parse(raw) as Partial<LLMConfig>;
    return {
      base_url: typeof parsed.base_url === "string" ? parsed.base_url : DEFAULT_LLM_CONFIG.base_url,
      model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : DEFAULT_LLM_CONFIG.model,
      api_key: typeof parsed.api_key === "string" ? parsed.api_key : "",
    };
  } catch {
    return DEFAULT_LLM_CONFIG;
  }
}

/** 将模型配置（含 api_key）仅保存到浏览器 localStorage（键名 citegrid_llm_config）。 */
export function saveLlmConfig(config: LLMConfig): void {
  try {
    const payload: LLMConfig = {
      base_url: config.base_url.trim(),
      model: config.model.trim() || DEFAULT_LLM_CONFIG.model,
      api_key: config.api_key,
    };
    localStorage.setItem(LLM_CONFIG_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* localStorage 不可用时静默忽略 */
  }
}

/** 从 base_url 推导简洁的供应商前缀，用于顶栏模型徽章显示。 */
export function inferProviderLabel(baseUrl: string): string {
  const lower = baseUrl.toLowerCase();
  if (!lower || lower.includes("localhost") || lower.includes("127.0.0.1") || lower.includes("11434")) {
    return "Ollama";
  }
  if (lower.includes("deepseek")) return "DeepSeek";
  if (lower.includes("generativelanguage.googleapis.com") || lower.includes("gemini")) return "Gemini";
  if (lower.includes("openai.com")) return "OpenAI";
  if (lower.includes("anthropic")) return "Claude";
  return "OpenAI API";
}

/** 按当前语言投影内置模板字段元数据（PRD §4.5-2）。 */
export function projectField(field: SchemaField, lang: Lang): SchemaField {
  if (lang === "en") {
    return {
      ...field,
      label: field.label_en || field.label,
      desc: field.desc_en || field.desc,
    };
  }
  return field;
}

export function projectSchema(schema: SchemaField[], lang: Lang): SchemaField[] {
  return schema.map((f) => projectField(f, lang));
}

/**
 * 计算字段提取语义指纹（必须传入未做 projectSchema 语言投影的原始 SchemaField）：
 * - 当 desc 非空时，指纹由 type + desc 决定（仅改展示名 label 或拖拽列顺序不会误触 Stale）
 * - 当 desc 为空时，label 本身即作为提取语义输入，指纹由 type + label 决定
 */
export function computeFieldFingerprint(field: Pick<SchemaField, "type" | "label" | "desc">): string {
  const normDesc = field.desc.trim().replace(/\s+/g, " ");
  const normLabel = field.label.trim().replace(/\s+/g, " ");
  const semantic = normDesc || normLabel;
  return `${field.type}|${semantic}`;
}

/**
 * 判断已提取字段是否因 Schema 变更而过期（Stale）：
 * - 必须传入未做 projectSchema 语言投影的原始 SchemaField（切换 ZH/EN 不误报）；
 * - v0.1 旧快照或 Demo 预置数据无 schema_fingerprint 时不误报（返回 false）。
 */
export function isFieldStale(
  fieldResult: FieldResult | undefined,
  rawField: Pick<SchemaField, "type" | "label" | "desc"> | undefined,
): boolean {
  if (!fieldResult || !rawField) return false;
  if (!fieldResult.schema_fingerprint) return false;
  return fieldResult.schema_fingerprint !== computeFieldFingerprint(rawField);
}

export interface SchemaDiffResult {
  addedKeys: string[];
  changedKeys: string[];
}

/**
 * 基于未做双语投影的原始 SchemaField 对比前后 Schema：
 * - addedKeys：新增字段 key；
 * - changedKeys：type / desc（desc 为空时回退 label）发生变化的字段 key。
 */
export function diffRawSchemas(
  prevSchema: SchemaField[],
  nextSchema: SchemaField[],
): SchemaDiffResult {
  const prevByKey = new Map(prevSchema.map((f) => [f.key, f]));
  const addedKeys: string[] = [];
  const changedKeys: string[] = [];
  for (const nextField of nextSchema) {
    const prevField = prevByKey.get(nextField.key);
    if (!prevField) {
      addedKeys.push(nextField.key);
    } else if (computeFieldFingerprint(prevField) !== computeFieldFingerprint(nextField)) {
      changedKeys.push(nextField.key);
    }
  }
  return { addedKeys, changedKeys };
}

/**
 * 应用用户对字段的编辑并按 PRD §3.3 规则清理失效的双语元数据：
 * - 新增字段（origField 为空）不写入 label_en / desc_en；
 * - 已有字段若 label 相对当前语言展示值发生变更，更新 label 并清理 label_en = undefined；
 * - 已有字段若 desc 相对当前语言展示值发生变更，更新 desc 并清理 desc_en = undefined；
 *   确保中英文界面切换后均立即显示用户最新修改，且原始 SchemaField 指纹与语言无关。
 */
export function applySchemaFieldEdits(
  origField: SchemaField | null | undefined,
  draft: { key: string; label: string; type: FieldType; desc: string },
  lang: Lang,
): SchemaField {
  const nextLabel = draft.label.trim();
  const nextDesc = draft.desc.trim();
  if (!origField) {
    return {
      key: draft.key,
      label: nextLabel,
      type: draft.type,
      desc: nextDesc,
    };
  }

  const origShown = projectField(origField, lang);
  const labelChanged = nextLabel !== origShown.label.trim();
  const descChanged = nextDesc !== origShown.desc.trim();

  const updated: SchemaField = {
    key: draft.key,
    label: labelChanged ? nextLabel : origField.label,
    type: draft.type,
    desc: descChanged ? nextDesc : origField.desc,
  };
  if (!labelChanged && origField.label_en) {
    updated.label_en = origField.label_en;
  }
  if (!descChanged && origField.desc_en) {
    updated.desc_en = origField.desc_en;
  }
  return updated;
}

/** 将提取响应字段初始化为前端 FieldResult（补齐 original_value / edited，可选写入原始字段 schema_fingerprint）。 */
export function initExtractedFields(
  rawFields: Record<string, ExtractedFieldPayload>,
  rawSchema?: SchemaField[],
): Record<string, FieldResult> {
  const fingerprintByKey = new Map<string, string>();
  if (rawSchema) {
    for (const sf of rawSchema) {
      fingerprintByKey.set(sf.key, computeFieldFingerprint(sf));
    }
  }
  const result: Record<string, FieldResult> = {};
  for (const [key, f] of Object.entries(rawFields)) {
    const val = Array.isArray(f.value) ? [...f.value] : f.value;
    const orig = Array.isArray(f.value) ? [...f.value] : f.value;
    const fp = fingerprintByKey.get(key);
    result[key] = {
      value: val,
      original_value: orig,
      edited: false,
      confidence: f.confidence,
      not_found: f.not_found,
      needs_review: f.needs_review,
      warning: f.warning,
      citations: f.citations,
      ...(fp !== undefined ? { schema_fingerprint: fp } : {}),
    };
  }
  return result;
}

/** 将 FieldResult.value 格式化为可编辑或展示的字符串。 */
export function formatFieldValue(value: FieldResult["value"]): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.join("; ");
  return String(value);
}

/** 将用户输入字符串解析回符合契约的类型（Number -> number、List -> string[]）。 */
export function parseFieldInput(raw: string, type: FieldType): FieldResult["value"] {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (type === "List") {
    const items = trimmed
      .split(/[;；,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return items.length > 0 ? items : null;
  }
  if (type === "Number") {
    const normalized = trimmed.replace(/[,\s¥￥$€£]/g, "");
    const num = Number(normalized);
    return Number.isFinite(num) && normalized !== "" ? num : trimmed;
  }
  return raw;
}

/** 比较当前值与 AI 原始值是否一致（用于 edited 留痕）。 */
export function valuesEqual(a: FieldResult["value"], b: FieldResult["value"]): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;
  return String(a) === String(b);
}

/** 克隆字段值（避免数组引用共享）。 */
export function cloneFieldValue(value: FieldResult["value"]): FieldResult["value"] {
  return Array.isArray(value) ? [...value] : value;
}

/** 格式化归一化坐标 [x0, y0, x1, y1]。 */
export function formatBBox(bbox: BBox): string {
  return `[${bbox.map((n) => n.toFixed(4)).join(", ")}]`;
}

/** 判断字段是否处于待复核状态。 */
export function isFieldNeedsReview(f: FieldResult | undefined): boolean {
  return Boolean(f && (f.needs_review || f.warning));
}

/** 统计文档待复核字段数。 */
export function countNeedsReview(doc: { fields: Record<string, FieldResult> }): number {
  let count = 0;
  for (const f of Object.values(doc.fields)) {
    if (isFieldNeedsReview(f)) count += 1;
  }
  return count;
}

/** 创建空字段占位，供尚未提取或缺失 key 时安全渲染。 */
export function emptyFieldResult(): FieldResult {
  return {
    value: null,
    original_value: null,
    edited: false,
    confidence: 0,
    not_found: true,
    needs_review: false,
    warning: null,
    citations: [],
  };
}

/** 生成简洁出处标签，如 "P.1 · B2" 或 "P.1, P.3 · B2, B9"。 */
export function formatCitationSummary(f: FieldResult | undefined): { pages: string; blocks: string; isMulti: boolean } {
  if (!f || f.citations.length === 0) return { pages: "", blocks: "", isMulti: false };
  const uniquePages = Array.from(new Set(f.citations.map((c) => c.page))).sort((a, b) => a - b);
  const blockIds = Array.from(new Set(f.citations.map((c) => c.block_id)));
  return {
    pages: uniquePages.map((p) => `P.${p}`).join(", "),
    blocks: blockIds.join(", "),
    isMulti: f.citations.length > 1,
  };
}
