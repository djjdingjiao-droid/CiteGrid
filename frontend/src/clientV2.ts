import { ApiError, request } from "./api";
import { uid } from "./resultReducer";
import type { WireDocument, WireSummary } from "./documentV2";
import type { JobRecord } from "./resultStore";
import type { Warning } from "./types";

export interface Pointer {
  doc_id: string;
  job_id: string;
  status: string;
}
export type Job<T = unknown> = Pointer & {
  operation: string;
  version: number;
  progress: {
    total: number;
    done: number;
    skipped: number;
    failed: number;
    page: number | null;
    preview_ready: boolean;
  };
  warnings: Warning[];
  result?: T;
  error?: { code: string; message: string };
  expires_at?: number;
  candidate?: "staged" | "applied" | "expired" | "discarded";
};

export async function getV2<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await request("/api/v2" + url, { signal, cache: "no-store" })).json();
}
export const liveDocuments = (signal?: AbortSignal) =>
  getV2<{ session_id: string; documents: WireSummary[] }>("/documents", signal);
export const readDocument = (id: string, signal?: AbortSignal) =>
  getV2<WireDocument>("/documents/" + encodeURIComponent(id), signal);
export const readJob = <T>(id: string, signal?: AbortSignal) =>
  getV2<Job<T>>("/jobs/" + encodeURIComponent(id), signal);
export const lookupRequest = <T = unknown>(id: string, signal?: AbortSignal) =>
  getV2<Pointer & { operation: string; receipt?: T }>("/requests/" + encodeURIComponent(id), signal);

export async function postV2<T>(
  url: string,
  body: { request_id: string; [key: string]: unknown },
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await (
      await request("/api/v2" + url, {
        method: "POST",
        signal,
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      })
    ).json();
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "NETWORK_ERROR" || signal?.aborted) throw e;
    // A lost reply is never permission to issue another billable request.
    const recovered = await lookupRequest<T>(body.request_id, signal).catch(() => null);
    if (recovered?.receipt) return recovered.receipt;
    if (recovered?.job_id) return recovered as T;
    throw new ApiError("REQUEST_UNKNOWN", "Request status is unknown");
  }
}

export async function cancelJob(id: string) {
  await request("/api/v2/jobs/" + encodeURIComponent(id), {
    method: "DELETE",
    headers: { "X-Request-ID": uid("cancel") },
  });
}

export async function deleteV2(id: string, revision: number) {
  const key = uid("delete");
  try {
    await request("/api/v2/documents/" + encodeURIComponent(id), {
      method: "DELETE",
      headers: { "X-Request-ID": key, "If-Match": String(revision) },
    });
  } catch (e) {
    if (!(e instanceof ApiError) || e.code !== "NETWORK_ERROR") throw e;
    const check = await lookupRequest<{ deleted: boolean }>(key);
    if (!check.receipt?.deleted) throw e;
  }
}

export function abortableDelay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new ApiError("ABORTED", "aborted"));
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(new ApiError("ABORTED", "aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function pollJob<T>(
  id: string,
  signal: AbortSignal,
  onProgress?: (job: Job<T>) => void | Promise<void>,
) {
  let delay = 500,
    attempts = 0;
  for (;;) {
    try {
      const state = await readJob<T>(id, signal);
      attempts = 0;
      await onProgress?.(state);
      if (state.status !== "queued" && state.status !== "running") return state;
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== "NETWORK_ERROR" || ++attempts >= 4) throw e;
    }
    await abortableDelay(document.hidden ? Math.max(2000, delay * 3) : delay, signal);
    delay = Math.min(2000, delay * 1.3);
  }
}

export type RememberJob = (record: JobRecord) => Promise<void>;
export function operationMessage(e: unknown, zh: boolean) {
  const code = e instanceof ApiError ? e.code : e instanceof Error ? e.message : "";
  const messages: Record<string, [string, string]> = {
    JOB_CONFLICT: [
      "此文档已有提取请求。请先检查其他窗口或恢复回执。",
      "An extraction already exists. Check other windows or review its receipt.",
    ],
    MISSING_TEMPLATE: ["此模板已移除，请重新选择。", "This template was removed. Select another one."],
    CONSENT_REQUIRED: ["请先确认覆盖范围。", "Confirm the changes first."],
    LAYOUT_MISMATCH: [
      "版式不符。请检查表头、列线和选区位置。",
      "Layout mismatch. Check headers, dividers and area.",
    ],
    COLUMN_CONFLICT: [
      "列线或选区切过文字，请退回并调整边界。",
      "A divider or selection cuts through text. Adjust the boundaries.",
    ],
    INVALID_NUMBER: [
      "数字列含有非数字内容，请检查表头和列类型。",
      "Check the header and data types. A numeric column contains text.",
    ],
    MISSING_HEADERS: [
      "请输入列名和对应的表头文字，或选择无表头。",
      "Enter names and header labels, or choose No header.",
    ],
    INVALID_RANGE: ["末行必须在数据起始行之后。", "The last row must follow the starting row."],
    TARGET_MISSING: ["目标已变更，请重新选择。", "Choose the destination again."],
    NO_TEXT_LAYER: ["此区域没有可用文字，请先识别或扩大选区。", "Read this page or select a larger area."],
    REGION_MISSING: ["缺少取值位置，请先在原文框选。", "Select a source area first."],
    NO_READABLE_TEXT: ["请先识别选区或页面文字。", "Read the selected pages or region first."],
    INVALID_LLM_CONFIG: ["请检查模型、地址和密钥。", "Check the model, endpoint and key."],
    LLM_TIMEOUT: [
      "模型请求超时，可能已计费。未自动重试。",
      "Model request timed out. Charges may apply. No retry was made.",
    ],
    LLM_AUTH_FAILED: ["模型认证失败，请检查密钥和权限。", "Check the model credentials and permissions."],
    LLM_RATE_LIMITED: [
      "请求过于频繁或额度不足。请稍后手动重试。",
      "Model rate or quota limit reached. Try again later.",
    ],
    LLM_UPSTREAM_ERROR: [
      "模型请求或响应无效，请检查模型和上下文长度。",
      "Check the model, response format and context limit.",
    ],
    PROMPT_TOO_LONG: ["单行或字段说明过长，请缩小范围。", "Reduce the row size or field descriptions."],
    REQUEST_BUDGET_EXCEEDED: [
      "超过本次模型请求上限，请缩小范围。",
      "Reduce the scope to fit the model request limit.",
    ],
    METHOD_UNAVAILABLE: ["当前服务不支持此提取方式。", "This extraction method is unavailable."],
    CANDIDATE_LIMIT: [
      "暂存空间不足，请使用或放弃已有预览。",
      "Use or discard previous previews to free space.",
    ],
    ROW_CONFLICT: ["无法唯一对应记录，请手动指定。", "Match the ambiguous rows manually."],
    EMPTY_REQUIRES_CONFIRMATION: [
      "无法确认记录数量。请检查范围，旧数据已保留。",
      "Uncertain row count. Check the range. Existing data was kept.",
    ],
    PARTIAL_REPLACEMENT: [
      "提取不完整，未替换原结果。请调整范围后重试。",
      "Incomplete extraction. Adjust the range and try again. Existing results were kept.",
    ],
    PARTIAL: ["存在未解决的缺口。请先核对。", "Review the missing ranges before continuing."],
    BLOCKED: ["请先处理行列归属和覆盖问题。", "Resolve row, column and coverage issues first."],
    ABORTED: ["已取消", "Cancelled"],
    REVISION_CONFLICT: ["文档已更改，请刷新后核对。", "The document changed. Reload to review it."],
    REQUEST_UNKNOWN: [
      "请求状态未知，请先刷新查看回执。不会自动重试。",
      "Status unknown. Reload to check the receipt. The request will not be repeated.",
    ],
    CANDIDATE_EXPIRED: ["预览已过期，请重新试提。", "Preview expired. Run the preview again."],
    NETWORK_ERROR: [
      "本地服务连接中断，请检查服务后重试。",
      "Local service unavailable. Check the connection and retry.",
    ],
    REMOTE_CONSENT_REQUIRED: [
      "服务或范围已变化，请重新确认发送。",
      "The service or range changed. Review and approve again.",
    ],
    INVALID_OCR_CONFIG: [
      "请检查完整服务地址、凭据和超时设置。仅本机回环服务可使用 HTTP。",
      "Check the URL, credentials and timeout. HTTP requires a loopback address.",
    ],
    OCR_AUTH_FAILED: [
      "外部识别认证失败，请检查 OCR 应用密钥与权限。",
      "Check the OCR application keys and permissions.",
    ],
    OCR_RATE_LIMITED: ["识别请求过于频繁，请稍后手动重试。", "OCR rate limit reached. Try again later."],
    OCR_QUOTA_EXCEEDED: ["外部识别额度不足，请检查服务额度。", "Check your OCR service quota."],
    OCR_UPSTREAM_ERROR: ["外部识别未完成，请检查服务和地址。", "Check the external OCR service and address."],
    OCR_UNAVAILABLE: [
      "本地识别不可用，请检查 RapidOCR 和 ONNX Runtime 安装。",
      "Check the local RapidOCR and ONNX Runtime installation.",
    ],
    OCR_TIMEOUT: ["本地识别超时，请缩小范围重试。", "Recognition timed out. Try a smaller area."],
    OCR_NO_TEXT: [
      "未读到文字，请检查页面方向或缩小范围。",
      "No text recognized. Check rotation or try a smaller area.",
    ],
    OCR_INVALID_RESPONSE: [
      "识别结果无效，请检查选区后重试。",
      "Invalid recognition response. Check the selected area.",
    ],
    INVALID_MERGE: ["请检查文件是否都已就绪。", "Check that all images are ready."],
    SAVE_FAILED: ["保存失败，请下载备份。", "Saving failed. Download a backup."],
    IMAGE_LIMIT_EXCEEDED: [
      "图片尺寸或页数超限，请缩小或拆分文件。",
      "Too many pages or pixels. Resize or split the file.",
    ],
    SESSION_LIMIT: [
      "会话空间不足，请导出并移除不再使用的文档。",
      "Workspace full. Export and remove unused documents.",
    ],
    QUEUE_FULL: [
      "识别队列已满，请稍后重试。",
      "Recognition queue full. Retry after the current items finish.",
    ],
    PDF_PARSE_FAILED: [
      "PDF 损坏或已加密，请先解密或重新导出。",
      "PDF damaged or encrypted. Unlock or re-export it.",
    ],
    UNSUPPORTED_FILE: [
      "图片损坏、格式不符或为动画，请转为 PNG 或 JPEG。",
      "Unsupported, animated or damaged file. Convert to PNG or JPEG.",
    ],
    FILE_READ_FAILED: ["无法读取文件，请检查访问权限。", "Cannot read the file. Check file access."],
    UPLOAD_BLOCKED: [
      "浏览器阻止了上传，请重新选择本地文件。",
      "Upload blocked. Select the local file again.",
    ],
    FILE_TOO_LARGE: ["文件过大，请拆分后导入。", "File too large. Split it before importing."],
  };
  if (e instanceof ApiError && zh && e.status && /[\u4e00-\u9fff]/.test(e.message) && messages[code])
    return e.message;
  return (
    messages[code]?.[zh ? 0 : 1] ??
    (zh ? "操作未完成，原结果已保留。" : "Operation incomplete. Existing results were kept.")
  );
}
