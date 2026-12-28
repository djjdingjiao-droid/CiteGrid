import type { CellInfo, Quad, Snapshot, Source, TemplateOptions, UndoEntry } from "./typesV2";

export type Lang = "zh" | "en";
export type FieldType = "String" | "Number" | "Date" | "List";
export type ExportFormat = "xlsx" | "csv" | "json";
export type BBox = [number, number, number, number]; // [x0,y0,x1,y1] 归一化，左上原点

export interface SchemaField {
  required?: boolean;
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  label_en?: string;
  desc_en?: string; // 内置模板双语元数据（可选）
}

export interface TemplatePreset extends Partial<TemplateOptions> {
  template_revision?: number;
  session_only?: boolean;
  id: string;
  name: string;
  name_en: string;
  schema: SchemaField[];
  builtin?: boolean; // 内置模板为 true，用户自定义模板为 false
  created_at?: string; // ISO 时间戳，仅自定义模板使用
}

export interface Block {
  source?: Source;
  text_revision?: number;
  quad?: Quad;
  ocr_confidence?: number | null;
  words?: { text: string; bbox: BBox; span?: [number, number]; ocr_confidence?: number | null }[];
  chars?: (BBox | null)[];
  alternative?: boolean;
  independent?: boolean;
  parent_block_ids?: string[];
  evidence_id?: string;
  occluded?: BBox[];
  edge?: boolean;
  tile?: number;
  block_id: string;
  page: number;
  text: string;
  bbox: BBox;
}

export interface Citation {
  page: number;
  block_id: string | null;
  bbox: BBox;
  source?: Source;
  text_revision?: number;
  ocr_confidence?: number | null;
  evidence_id?: string;
  parent_block_ids?: string[];
  quad?: Quad;
  span?: [number, number];
  text?: string;
}

export interface Warning {
  code: string;
  message: string;
  pages?: number[];
}

export interface FieldResult extends Partial<CellInfo> {
  value: string | number | string[] | null;
  original_value: string | number | string[] | null; // AI 原始值，修改留痕用
  edited: boolean; // value !== original_value
  confidence: number;
  not_found: boolean;
  needs_review: boolean; // 用户点“确认”后置 false
  warning: string | null;
  citations: Citation[];
  schema_fingerprint?: string; // 提取时对应的字段定义指纹，用于 Stale 变更检测
}

export type DocStatus = "parsing" | "parsed" | "extracting" | "extracted" | "error";

export interface PageInfo {
  page: number;
  width: number;
  height: number;
  read_regions?: BBox[];
  status?: "pending" | "running" | "partial" | "ready" | "blank" | "failed" | "cancelled";
  source?: Source | "mixed" | "none";
  unit?: "px" | "pt";
  text_revision?: number;
  rotation?: number;
  warnings?: Warning[];
  reason?: string;
  preview?: { kind: "pdf" | "tiles"; tiles?: BBox[]; scales?: number[] };
  source_filename?: string;
  source_page?: number;
}
export type SourceStatus = "preview_ready" | "recognizing" | "ready" | "partial" | "failed";

export interface DocState extends Partial<Omit<Snapshot, "fields">> {
  kind?: "image" | "pdf" | "image_set";
  sourceStatus?: SourceStatus;
  active_job_id?: string | null;
  request_id?: string;
  uploadError?: string;
  progress?: { done: number; total: number; failed: number; skipped: number; page: number | null };
  sourceUndoId?: string | null;
  undoEntry?: UndoEntry;
  batchUndoEntry?: UndoEntry;
  doc_id: string;
  filename: string;
  template_id?: string;
  page_count: number;
  pages: PageInfo[];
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
  pages: PageInfo[];
  blocks: Block[];
}

/** `GET /api/documents` 的响应（当前后端运行周期内的会话文档列表）。 */
export interface SessionDocumentsResponse {
  session_id: string;
  doc_ids: string[];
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

export type LLMProviderId = "ollama" | "deepseek" | "openai" | "gemini" | "custom";

export interface LLMProfilesStore {
  version: 1;
  config_revision?: number;
  active_provider: LLMProviderId;
  profiles: Partial<Record<LLMProviderId, LLMConfig>>;
}

export interface TestLLMResponse {
  ok: boolean;
  model: string;
  latency_ms: number;
}

export interface GeneratedSchemaField {
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  sample_value: string | null;
}

export interface GenerateSchemaRequest {
  doc_id?: string | null;
  prompt?: string;
  lang: Lang;
  existing_keys?: string[];
  max_fields?: number;
  llm_config: LLMConfig;
}

export interface GenerateSchemaResponse {
  suggested_name: string;
  suggested_name_en: string;
  model: string;
  generate_ms: number;
  warnings: Warning[];
  fields: GeneratedSchemaField[];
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
