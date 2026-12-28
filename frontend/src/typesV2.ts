import type { BBox, Citation, DocState, FieldResult, SchemaField, TemplatePreset } from "./types";

export type Structure = "single" | "records" | "master_detail";
export type Method = "smart" | "fixed";
export type Origin = Method | "manual" | "selection";
export type Source = "native" | "local_ocr" | "remote_ocr" | "manual_region";
export type Quad = [[number, number], [number, number], [number, number], [number, number]];
export type Value = FieldResult["value"];
export type Address = { doc_id: string; key: string } & (
  | { scope: "document"; row_id: null }
  | { scope: "row"; row_id: string }
);
export type Target = { key: string; row_id: string | null };

export interface RegionBase {
  id: string;
  page_rule: "first" | "last" | "each" | "number";
  page?: number;
  bbox: BBox;
}
export interface RectRegion extends RegionBase {
  kind: "rect";
  scope: "document";
  key: string;
  page_aspect: number;
}
export interface LabelRegion extends RegionBase {
  kind: "label";
  scope: "document";
  key: string;
  anchor: { text: string; bbox: BBox; side: "right" | "below" };
  search_bbox?: BBox;
}
export interface TableRegion extends RegionBase {
  kind: "table";
  scope: "table";
  columns: { key: string; x: [number, number]; header_center?: number }[];
  header: string[] | null;
  row_start_key: string;
  line_height: number;
  stop_labels: string[];
  continuation: "repeat_header" | "continuous";
  page_aspect?: number;
  stop_key?: string;
  end_y?: number;
  wrap_keys?: string[];
}
export type Region = RectRegion | LabelRegion | TableRegion;
export interface TemplateOptions {
  structure: Structure;
  row_schema: SchemaField[];
  row_key: string[];
  default_method: Method;
  regions: Region[];
  checks: { kind: "sum"; row_field: string; document_field: string; tolerance: string }[];
}
export type Template = Pick<TemplatePreset, "name" | "name_en" | "schema"> & TemplateOptions;
export interface Binding {
  template_id: string | null;
  template_revision: number;
  origin: "none" | "auto" | "explicit" | "sample" | "applied";
}
export interface Confirmation {
  cell_revision: number;
  evidence_revision: number;
  schema_fingerprint: string;
}
export interface CellInfo extends Confirmation {
  original_citations: Citation[];
  original_model_confidence?: number | null;
  origin: Origin;
  source_edited: boolean;
  state: "pending" | "present" | "not_found" | "unreadable" | "failed" | "blocked";
  model_confidence: number | null;
  ocr_confidence: number | null;
  evidence_status: "matched" | "partial" | "mismatch" | "missing" | "unverified";
  issues: string[];
  confirmed_revision: Confirmation | null;
}
export type Cell = FieldResult & CellInfo;
export type Cells = Record<string, Cell>;
export interface Row {
  row_id: string;
  order: number;
  fields: Cells;
  origin: Origin;
  source_refs: Citation[];
  row_revision: number;
}
export interface Issue {
  issue_id: string;
  code: string;
  severity: "info" | "review" | "block";
  page?: number;
  bbox?: BBox;
  row_id?: string;
  candidate_id?: string;
  key?: string;
  resolution?: string;
  difference?: string;
}
export interface CoverageRange {
  page: number;
  bbox?: BBox;
  reason: string;
  row_id?: string;
  key?: string;
  revision?: number;
}
export interface Coverage {
  requested_pages: number[];
  completed_pages: number[];
  missing_ranges: CoverageRange[];
  truncated: boolean;
  expected_rows: number | null;
  observed_rows: number;
  count_status: "not_applicable" | "exact" | "unknown" | "confirmed";
  exclusions: CoverageRange[];
}
export interface Snapshot {
  version: 2;
  session_id: string;
  doc_id: string;
  filename: string;
  import_batch_id: string;
  import_index: number;
  queue_order: number;
  source_doc_ids?: string[];
  binding: Binding;
  template_snapshot: Template | null;
  text_revision_by_page: Record<number, number>;
  base_revision: number;
  result_revision: number;
  structure: Structure;
  run_state: "never" | "complete" | "partial" | "failed";
  coverage: Coverage;
  fields: Cells;
  rows: Row[];
  issues: Issue[];
  verified: boolean;
  undo: { last?: string; batch?: string; recognition?: string };
  deleted_rows: Record<string, number>;
}
export interface UndoEntry {
  id: string;
  before: Snapshot;
  after_revision: number;
  batch_id?: string;
  /** Only cells written by this batch. Cross-template changes require an exact document revision. */
  written?: [rowId: string | null, key: string, cellRevision: number, evidenceRevision: number][];
  whole?: boolean;
}
export type ResultDoc = DocState & Snapshot;

export interface Capabilities {
  formats: string[];
  local_ocr_ready: boolean;
  ocr_backends: string[];
  protocol_versions: number[];
  features: Partial<
    Record<
      | "results_v2"
      | "image_import"
      | "recognition"
      | "selection"
      | "tables"
      | "batch_apply"
      | "smart_v2"
      | "export_v2",
      boolean
    >
  >;
  limits: Record<string, number>;
}
