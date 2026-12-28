import { IS_DEMO_MODE } from "./config";
import { sniffMime, type ImportItem } from "./documentV2";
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

export async function request(input: string, init?: RequestInit): Promise<Response> {
  if (IS_DEMO_MODE) throw new ApiError("DEMO_OFFLINE", "Offline demo");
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

/** 将 64 MB 以内的本地文件先读入内存 Blob 再上传，绕开浏览器网络进程沙盒对受限路径的 ERR_ACCESS_DENIED / ERR_UPLOAD_FILE_CHANGED。 */
const MAX_UPLOAD_BUFFER_BYTES = 64 * 1024 * 1024;
const BACKEND_PROBE_TIMEOUT_MS = 3000;

async function prepareUploadPayload(file: File, signal?: AbortSignal): Promise<Blob> {
  if (signal?.aborted) throw new ApiError("ABORTED", "aborted");
  try {
    if (file.size <= MAX_UPLOAD_BUFFER_BYTES) {
      const buf = await file.arrayBuffer();
      if (signal?.aborted) throw new ApiError("ABORTED", "aborted");
      return new Blob([buf], { type: file.type || (await sniffMime(new Blob([buf]))) });
    }
    // 超大文件不整体读入内存，仅探测首字节以确认浏览器具备本地读取权限
    await file.slice(0, 1).arrayBuffer();
    if (signal?.aborted) throw new ApiError("ABORTED", "aborted");
    return file;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (signal?.aborted || (e instanceof DOMException && e.name === "AbortError")) {
      throw new ApiError("ABORTED", "aborted");
    }
    throw new ApiError("FILE_READ_FAILED", "file read failed");
  }
}

async function isBackendReachable(signal?: AbortSignal): Promise<boolean> {
  if (IS_DEMO_MODE || signal?.aborted) return false;
  const probeCtrl = new AbortController();
  const onParentAbort = () => probeCtrl.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => probeCtrl.abort(), BACKEND_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch("/api/documents", {
      method: "GET",
      cache: "no-store",
      signal: probeCtrl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onParentAbort);
  }
}

async function sendUpload(file: File, signal?: AbortSignal, item?: ImportItem) {
  const payload = await prepareUploadPayload(file, signal);
  const form = new FormData();
  form.append("file", payload, file.name);
  try {
    if (item) {
      form.append("recognition", item.mode);
      for (const key of ["request_id", "import_batch_id", "import_index", "queue_order"] as const)
        form.append(key, String(item[key]));
    }
    return await request(item ? "/api/v2/documents" : "/api/documents", {
      method: "POST",
      body: form,
      signal,
    });
  } catch (e) {
    if (e instanceof ApiError && e.code === "NETWORK_ERROR") {
      if (await isBackendReachable(signal)) {
        throw new ApiError("UPLOAD_BLOCKED", "upload blocked");
      }
      if (signal?.aborted) throw new ApiError("ABORTED", "aborted");
    }
    throw e;
  }
}

export async function uploadDocument(file: File, signal?: AbortSignal): Promise<ParseResponse> {
  return (await sendUpload(file, signal)).json();
}

export async function uploadItem(
  item: ImportItem,
  signal?: AbortSignal,
): Promise<import("./clientV2").Pointer> {
  return (await sendUpload(item.file, signal, item)).json();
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
  payload: ExportRequest | ReturnType<typeof import("./exportV2").exportPayload>,
  signal?: AbortSignal,
): Promise<{ blob: Blob; filename: string }> {
  const res = await request("template" in payload ? "/api/v2/export" : "/api/export", {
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
