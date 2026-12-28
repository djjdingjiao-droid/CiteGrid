import { templateDefinition } from "./templateV2.ts";
import type { FieldType, GenerateSchemaResponse, Warning } from "./types";
import type { Structure, Template } from "./typesV2";

export interface DraftCandidate {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  sample_value: string | null;
  checked: boolean;
  detail?: boolean;
}
export interface DesignResponse {
  doc_id?: string;
  base_revision?: number;
  template_draft: Template;
  reasons: string[];
  sample_rows: Record<string, string | null>[];
  estimated_rows?: number;
  warnings: Warning[];
}
export interface DesignView extends GenerateSchemaResponse {
  structure?: Structure;
  detail?: string[];
  reasons?: string[];
  preview?: DesignResponse["sample_rows"];
  estimate?: number;
}
export function designView(data: DesignResponse, model: string, ms: number): DesignView {
  const t = templateDefinition(data.template_draft);
  return {
    model,
    generate_ms: ms,
    suggested_name: t.name,
    suggested_name_en: t.name_en,
    structure: t.structure,
    detail: t.row_schema.map((f) => f.key),
    reasons: data.reasons,
    preview: data.sample_rows.slice(0, 3),
    estimate: data.estimated_rows,
    warnings: data.warnings,
    fields: [...t.schema, ...t.row_schema].map((f) => ({
      ...f,
      sample_value: data.sample_rows[0]?.[f.key] ?? null,
    })),
  };
}

export function partitionDraft<T extends { detail?: boolean }>(items: T[], structure: Structure) {
  const schema: T[] = [],
    row_schema: T[] = [];
  for (const item of items) {
    (structure === "records" || (structure === "master_detail" && item.detail) ? row_schema : schema).push(
      item,
    );
  }
  if ((structure !== "records" && !schema.length) || (structure !== "single" && !row_schema.length))
    throw new Error("LEVEL_REQUIRED");
  return { schema, row_schema };
}
