// 前端 TypeScript 类型契约 —— 严格对齐 docs/citegrid-prd-and-plan.md §4.5 第 4 小节，禁止自造字段。

export type Lang = "zh" | "en";
export type FieldType = "String" | "Number" | "Date" | "List";
export type ExportFormat = "xlsx" | "csv" | "json";
export type BBox = [number, number, number, number]; // [x0,y0,x1,y1] 归一化，左上原点

export interface SchemaField {
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  label_en?: string;
  desc_en?: string; // 内置模板双语元数据（可选）
}

export interface TemplatePreset {
  id: string;
  name: string;
  name_en: string;
  schema: SchemaField[];
}

export interface Block {
  block_id: string;
  page: number;
  text: string;
  bbox: BBox;
}

export interface Citation {
  page: number;
  block_id: string;
  bbox: BBox;
}

export interface Warning {
  code: string;
  message: string;
  pages?: number[];
}

export interface FieldResult {
  value: string | number | string[] | null;
  original_value: string | number | string[] | null; // AI 原始值，修改留痕用
  edited: boolean; // value !== original_value
  confidence: number;
  not_found: boolean;
  needs_review: boolean; // 用户点“确认”后置 false
  warning: string | null;
  citations: Citation[];
}

export type DocStatus = "parsing" | "parsed" | "extracting" | "extracted" | "error";

export interface DocState {
  doc_id: string;
  filename: string;
  page_count: number;
  pages: { page: number; width: number; height: number }[];
  blocks: Block[];
  warnings: Warning[];
  status: DocStatus;
  error?: string;
  fields: Record<string, FieldResult>;
  verified: boolean;
}

/** `POST /api/documents` 的响应（§4.5 第 2 小节「解析响应 JSON」）。 */
export interface ParseResponse {
  doc_id: string;
  filename: string;
  engine: string;
  parse_ms: number;
  page_count: number;
  warnings: Warning[];
  pages: { page: number; width: number; height: number }[];
  blocks: Block[];
}

/** `GET /api/templates` 的响应（§4.5 第 2 小节）。 */
export interface TemplatesResponse {
  templates: TemplatePreset[];
}

/** `POST /api/extract` 请求中的模型配置（§4.5 第 2 小节）。 */
export interface LLMConfig {
  base_url: string;
  model: string;
  api_key: string;
}

/** 后端 `POST /api/extract` 返回的单字段结果（不含前端初始化的 original_value / edited）。 */
export interface ExtractedFieldPayload {
  value: string | number | string[] | null;
  confidence: number;
  not_found: boolean;
  needs_review: boolean;
  warning: string | null;
  citations: Citation[];
}

/** `POST /api/extract` 的响应（§4.5 第 2 小节）。 */
export interface ExtractResponse {
  doc_id: string;
  model: string;
  extract_ms: number;
  warnings: Warning[];
  fields: Record<string, ExtractedFieldPayload>;
}

/** `POST /api/export` 请求体（§4.5 第 2 小节）。 */
export interface ExportRequest {
  format: ExportFormat;
  lang: Lang;
  include_citations: boolean;
  verified_only: boolean;
  schema: SchemaField[];
  documents: {
    doc_id: string;
    filename: string;
    verified: boolean;
    fields: Record<string, FieldResult>;
  }[];
}

/** 统一错误响应：`{ error: { code, message } }`。 */
export interface ApiErrorBody {
  error: { code: string; message: string };
}
