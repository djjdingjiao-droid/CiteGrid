import { uid } from "./resultReducer.ts";
import type { BBox } from "./types";

export type Provider = "http_v1" | "baidu_general";
export interface OCRSettings {
  provider: Provider;
  endpoint: string;
  api_key: string;
  secret_key: string;
  timeout_s: number;
  language: "zh_en" | "en";
  version: number;
}
export type RangeRequest = {
  doc_id: string;
  base_revision: number;
  targets: { page: number; bbox?: BBox }[];
  rotation: number;
};
export const newSettings = (provider: Provider = "http_v1"): OCRSettings => ({
  provider,
  endpoint: "",
  api_key: "",
  secret_key: "",
  timeout_s: 30,
  language: "zh_en",
  version: 1,
});

export function remoteEndpoint(s: OCRSettings) {
  const error = new Error("INVALID_OCR_CONFIG");
  if (!Number.isInteger(s.timeout_s) || s.timeout_s < 5 || s.timeout_s > 120) throw error;
  if (s.provider === "baidu_general") {
    if (!s.api_key.trim() || !s.secret_key.trim()) throw error;
    return { host: "aip.baidubce.com", local: false };
  }
  try {
    const raw = s.endpoint.trim();
    if (/[\s\\#]/.test(raw) || !/^https?:\/\//i.test(raw) || /@/.test(raw.split("/")[2])) throw error;
    const u = new URL(raw);
    const local = ["localhost", "[::1]"].includes(u.hostname) || /^127(?:\.\d+){3}$/.test(u.hostname);
    if (
      !u.hostname ||
      u.username ||
      u.password ||
      u.port === "0" ||
      !(u.protocol === "https:" || (u.protocol === "http:" && local))
    )
      throw error;
    for (const k of u.searchParams.keys())
      if (
        /^(api[-_]?key|access[-_]token|token|password|authorization|secret[-_]key|client[-_]secret|key)$/i.test(
          k,
        )
      )
        throw error;
    return { host: u.host, local };
  } catch {
    throw error;
  }
}

export function prepareConsent(
  s: OCRSettings,
  range: RangeRequest | undefined,
  tiles: number,
  serverTime: number,
) {
  const endpoint = remoteEndpoint(s);
  if (!Number.isInteger(tiles) || tiles < 1 || !Number.isFinite(serverTime))
    throw new Error("REMOTE_CONSENT_REQUIRED");
  const { provider, version, language, timeout_s, api_key, secret_key } = s;
  const consent = {
    ...structuredClone(range),
    purpose: range ? "recognize" : "test",
    provider,
    request_id: uid("ocr"),
    host: endpoint.host,
    language,
    config_revision: version,
    max_requests: tiles + (provider === "baidu_general" ? 1 : 0),
    expires_at: Math.floor(serverTime) + 295,
  };
  // Keep the comparison inside this transient plan. Nothing secret is persisted with the job record.
  const url = s.endpoint;
  const matches = (current: OCRSettings) =>
    current.provider === provider &&
    current.version === version &&
    current.language === language &&
    current.timeout_s === timeout_s &&
    current.api_key === api_key &&
    current.secret_key === secret_key &&
    current.endpoint === url;
  return { consent, local: endpoint.local, matches, used: false };
}
export type Approval = ReturnType<typeof prepareConsent>;

export function confirmRemote(
  s: OCRSettings,
  draft: Approval,
  range: RangeRequest | undefined,
  confirmed: boolean,
  serverTime: number,
) {
  const { consent: c } = draft;
  if (
    !confirmed ||
    draft.used ||
    !draft.matches(s) ||
    !Number.isFinite(serverTime) ||
    serverTime >= c.expires_at ||
    c.purpose !== (range ? "recognize" : "test") ||
    c.doc_id !== range?.doc_id ||
    c.base_revision !== range?.base_revision ||
    c.rotation !== range?.rotation ||
    JSON.stringify(c.targets) !== JSON.stringify(range?.targets) ||
    c.host !== remoteEndpoint(s).host
  )
    throw new Error("REMOTE_CONSENT_REQUIRED");
  draft.used = true;
  const baidu = s.provider === "baidu_general";
  const credentials = {
    ...(s.api_key.trim() ? { api_key: s.api_key.trim() } : {}),
    ...(baidu ? { secret_key: s.secret_key.trim() } : {}),
  };
  return {
    request_id: c.request_id,
    provider: s.provider,
    language: s.language,
    remote: {
      ...(!baidu ? { endpoint: s.endpoint.trim() } : {}),
      credentials,
      timeout_s: s.timeout_s,
      config_revision: s.version,
      consent: c,
    },
  };
}
export type RemoteCall = ReturnType<typeof confirmRemote>;
