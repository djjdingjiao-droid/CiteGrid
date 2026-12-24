import type { BBox, ExtractedFieldPayload, FieldResult, FieldType, Lang, LLMConfig, SchemaField } from "./types";

export const LLM_CONFIG_STORAGE_KEY = "citegrid_llm_config";

export const DEFAULT_LLM_CONFIG: LLMConfig = {
  base_url: "http://localhost:11434/v1",
  model: "qwen2.5:14b",
  api_key: "",
};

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

/** 将提取响应字段初始化为前端 FieldResult（补齐 original_value / edited）。 */
export function initExtractedFields(rawFields: Record<string, ExtractedFieldPayload>): Record<string, FieldResult> {
  const result: Record<string, FieldResult> = {};
  for (const [key, f] of Object.entries(rawFields)) {
    const val = Array.isArray(f.value) ? [...f.value] : f.value;
    const orig = Array.isArray(f.value) ? [...f.value] : f.value;
    result[key] = {
      value: val,
      original_value: orig,
      edited: false,
      confidence: f.confidence,
      not_found: f.not_found,
      needs_review: f.needs_review,
      warning: f.warning,
      citations: f.citations,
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
