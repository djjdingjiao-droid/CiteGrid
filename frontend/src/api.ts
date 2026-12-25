import type {
  ApiErrorBody,
  ExportRequest,
  ExtractResponse,
  GenerateSchemaRequest,
  GenerateSchemaResponse,
  LLMConfig,
  ParseResponse,
  SchemaField,
  SessionDocumentsResponse,
  TemplatesResponse,
  TestLLMResponse,
} from "./types";

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as Partial<ApiErrorBody>;
    if (body.error?.code) return new ApiError(body.error.code, body.error.message ?? "", res.status);
  } catch {
    /* 非 JSON 响应 */
  }
  return new ApiError("UNKNOWN", `HTTP ${res.status}`, res.status);
}

async function request(input: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(input, init);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw new ApiError("ABORTED", "aborted");
    throw new ApiError("NETWORK_ERROR", "network error");
  }
  if (!res.ok) throw await toApiError(res);
  return res;
}

export async function uploadDocument(file: File, signal?: AbortSignal): Promise<ParseResponse> {
  const form = new FormData();
  form.append("file", file);
  const res = await request("/api/documents", { method: "POST", body: form, signal });
  return (await res.json()) as ParseResponse;
}

export async function fetchSessionDocuments(signal?: AbortSignal): Promise<SessionDocumentsResponse> {
  const res = await request("/api/documents", { method: "GET", signal });
  return (await res.json()) as SessionDocumentsResponse;
}

export async function fetchDocument(docId: string, signal?: AbortSignal): Promise<ParseResponse> {
  const res = await request(`/api/documents/${encodeURIComponent(docId)}`, { method: "GET", signal });
  return (await res.json()) as ParseResponse;
}

export async function deleteDocument(docId: string): Promise<void> {
  await request(`/api/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
}

export function documentFileUrl(docId: string): string {
  return `/api/documents/${encodeURIComponent(docId)}/file`;
}

export async function fetchTemplates(signal?: AbortSignal): Promise<TemplatesResponse> {
  const res = await request("/api/templates", { method: "GET", signal });
  return (await res.json()) as TemplatesResponse;
}

export async function testLlmConnection(
  llmConfig: LLMConfig,
  signal?: AbortSignal,
): Promise<TestLLMResponse> {
  const res = await request("/api/test-llm", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ llm_config: llmConfig }),
    signal,
  });
  return (await res.json()) as TestLLMResponse;
}

export async function generateSchema(
  req: GenerateSchemaRequest,
  signal?: AbortSignal,
): Promise<GenerateSchemaResponse> {
  const res = await request("/api/schemas/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  return (await res.json()) as GenerateSchemaResponse;
}

export async function extractDocument(
  docId: string,
  schema: SchemaField[],
  llmConfig: LLMConfig,
  signal?: AbortSignal,
): Promise<ExtractResponse> {
  const cleanSchema = schema.map(({ key, label, type, desc }) => ({ key, label, type, desc }));
  const res = await request("/api/extract", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ doc_id: docId, schema: cleanSchema, llm_config: llmConfig }),
    signal,
  });
  return (await res.json()) as ExtractResponse;
}

function parseDownloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utfMatch = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1]);
    } catch {
      /* ignore */
    }
  }
  const simpleMatch = header.match(/filename="([^"]+)"|filename=([^;\s]+)/i);
  return simpleMatch?.[1] || simpleMatch?.[2] || fallback;
}

/** 调用无状态 `POST /api/export` 生成并返回文件 Blob 与文件名。 */
export async function exportDocuments(
  payload: ExportRequest,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const res = await request("/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  const blob = await res.blob();
  const filename = parseDownloadFilename(
    res.headers.get("Content-Disposition"),
    `citegrid_export.${payload.format}`,
  );
  return { blob, filename };
}
