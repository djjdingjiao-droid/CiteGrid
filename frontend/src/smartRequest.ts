/** Keep credentials out of templates, receipts, result snapshots and fixed extraction. */
import type { LLMConfig, LLMProfilesStore, LLMProviderId } from "./types";
import type { Method } from "./typesV2";

export interface ModelAccess {
  enabled: boolean;
  config?: LLMConfig;
  revision: number;
  setup: () => void;
}
export function modelLabel(config?: LLMConfig) {
  if (!config?.model.trim()) return "";
  try {
    const url = new URL(config.base_url);
    if (!["http:", "https:"].includes(url.protocol) || url.search || url.username || url.password || url.hash)
      return "";
    return config.model.trim() + " · " + url.host;
  } catch {
    return "";
  }
}
export const modelBudget = (pages: number) => Math.max(12, Math.max(1, pages) * 2 + 1);

export function modelArguments(
  method: Method,
  config: LLMConfig | undefined,
  revision: number,
  pages: number,
) {
  if (method === "fixed") return {};
  if (!config || !modelLabel(config)) throw new Error("INVALID_LLM_CONFIG");
  const { model, api_key, base_url } = config;
  return {
    llm_config: { model, base_url, api_key },
    provider_config_revision: revision,
    request_budget: modelBudget(pages),
  };
}

/** A non-secret opaque revision changes on credential edits, even when the endpoint is unchanged. */
export function nextConfigRevision(old: LLMProfilesStore, provider: LLMProviderId, config: LLMConfig) {
  const prev = old.profiles[old.active_provider],
    n = old.config_revision ?? 0;
  if (
    old.active_provider === provider &&
    prev &&
    prev.api_key === config.api_key &&
    prev.base_url === config.base_url &&
    prev.model === config.model
  )
    return n;
  return Math.max(n + 1, Date.now());
}
