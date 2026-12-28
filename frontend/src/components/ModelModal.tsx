import { Icon } from "./Icon";
import { useEffect, useRef, useState } from "react";
import { ApiError, testLlmConnection } from "../api";
import { IS_DEMO_MODE } from "../config";
import { isProfileConfigured, isValidHttpUrl, LLM_PROVIDER_IDS } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { LLMConfig, LLMProfilesStore, LLMProviderId } from "../types";
import { ModalDialog } from "./ModalDialog";

interface ProviderMeta {
  id: LLMProviderId;
  labelKey:
    | "model.provider.ollama"
    | "model.provider.deepseek"
    | "model.provider.openai"
    | "model.provider.gemini"
    | "model.provider.custom";
  baseUrlPlaceholder: string;
  modelPlaceholder: string;
  apiKeyPlaceholder: string;
}

const PROVIDER_META: Record<LLMProviderId, ProviderMeta> = {
  ollama: {
    id: "ollama",
    labelKey: "model.provider.ollama",
    baseUrlPlaceholder: "http://localhost:11434/v1",
    modelPlaceholder: "qwen2.5:14b",
    apiKeyPlaceholder: "",
  },
  deepseek: {
    id: "deepseek",
    labelKey: "model.provider.deepseek",
    baseUrlPlaceholder: "https://api.deepseek.com/v1",
    modelPlaceholder: "deepseek-chat",
    apiKeyPlaceholder: "sk-...",
  },
  openai: {
    id: "openai",
    labelKey: "model.provider.openai",
    baseUrlPlaceholder: "https://api.openai.com/v1",
    modelPlaceholder: "gpt-4o-mini",
    apiKeyPlaceholder: "sk-...",
  },
  gemini: {
    id: "gemini",
    labelKey: "model.provider.gemini",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta/openai/",
    modelPlaceholder: "gemini-2.5-flash",
    apiKeyPlaceholder: "AIza...",
  },
  custom: {
    id: "custom",
    labelKey: "model.provider.custom",
    baseUrlPlaceholder: "https://your-endpoint.com/v1",
    modelPlaceholder: "deepseek-v4.1-flash",
    apiKeyPlaceholder: "sk-...",
  },
};

type DraftMap = Record<LLMProviderId, LLMConfig>;

interface FieldErrors {
  base_url?: string;
  model?: string;
  api_key?: string;
}

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; latencyMs: number; model: string }
  | { status: "error"; message: string };

function emptyConfig(): LLMConfig {
  return { base_url: "", model: "", api_key: "" };
}

function buildInitialDrafts(store: LLMProfilesStore): DraftMap {
  return {
    ollama: store.profiles.ollama ? { ...store.profiles.ollama } : emptyConfig(),
    deepseek: store.profiles.deepseek ? { ...store.profiles.deepseek } : emptyConfig(),
    openai: store.profiles.openai ? { ...store.profiles.openai } : emptyConfig(),
    gemini: store.profiles.gemini ? { ...store.profiles.gemini } : emptyConfig(),
    custom: store.profiles.custom ? { ...store.profiles.custom } : emptyConfig(),
  };
}

interface Props {
  open: boolean;
  store: LLMProfilesStore;
  onClose: () => void;
  onSaveProfile: (provider: LLMProviderId, config: LLMConfig) => boolean;
  onSwitchActive: (provider: LLMProviderId) => boolean;
  onOCR?: () => void;
}

export function ModelModal({ open, store, onClose, onSaveProfile, onSwitchActive, onOCR }: Props) {
  const { t, err, lang } = useI18n();
  const [saveFailed, setSaveFailed] = useState(false);
  const [editingProvider, setEditingProvider] = useState<LLMProviderId>(store.active_provider);
  const [drafts, setDrafts] = useState<DraftMap>(() => buildInitialDrafts(store));
  const [showKey, setShowKey] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [testState, setTestState] = useState<TestState>({ status: "idle" });
  const prevOpenRef = useRef(false);
  const testAbortRef = useRef<AbortController | null>(null);

  const abortTest = () => {
    if (testAbortRef.current) {
      testAbortRef.current.abort();
      testAbortRef.current = null;
    }
  };

  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const justClosed = !open && prevOpenRef.current;
    prevOpenRef.current = open;
    if (justClosed) {
      abortTest();
      setTestState({ status: "idle" });
      return;
    }
    if (!justOpened) return;
    setSaveFailed(false);
    setEditingProvider(store.active_provider);
    setDrafts(buildInitialDrafts(store));
    setShowKey(false);
    setErrors({});
    setTestState({ status: "idle" });
  }, [open, store]);

  useEffect(() => () => abortTest(), []);

  const currentMeta = PROVIDER_META[editingProvider];
  const currentDraft = drafts[editingProvider];
  const isCurrentActiveConfigured =
    store.active_provider === editingProvider &&
    isProfileConfigured(editingProvider, store.profiles[editingProvider]);
  const isEditingConfigured = isProfileConfigured(editingProvider, store.profiles[editingProvider]);

  const validateDraft = (provider: LLMProviderId, cfg: LLMConfig): FieldErrors => {
    const next: FieldErrors = {};
    const url = cfg.base_url.trim();
    if (!url) {
      next.base_url = t("model.err.baseUrlRequired");
    } else if (!isValidHttpUrl(url)) {
      next.base_url = t("model.err.baseUrlInvalid");
    }
    if (!cfg.model.trim()) {
      next.model = t("model.err.modelRequired");
    }
    if (provider !== "ollama" && !cfg.api_key.trim()) {
      next.api_key = t("model.err.apiKeyRequired");
    }
    return next;
  };

  const updateDraftField = (field: keyof LLMConfig, value: string) => {
    setDrafts((prev) => ({
      ...prev,
      [editingProvider]: {
        ...prev[editingProvider],
        [field]: value,
      },
    }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (testState.status !== "idle") {
      abortTest();
      setTestState({ status: "idle" });
    }
  };

  const handleSelectTab = (id: LLMProviderId) => {
    if (id === editingProvider) return;
    abortTest();
    setEditingProvider(id);
    setSaveFailed(false);
    setShowKey(false);
    setErrors({});
    setTestState({ status: "idle" });

    // 点到已配好的 Tab 立即切换生效；未配置的 Tab 仅切表单，不动当前生效模型
    if (isProfileConfigured(id, store.profiles[id]) && id !== store.active_provider) {
      if (!onSwitchActive(id)) setSaveFailed(true);
    }
  };

  const handleTestConnection = async () => {
    if (IS_DEMO_MODE) return;
    const validationErrors = validateDraft(editingProvider, currentDraft);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setTestState({ status: "idle" });
      return;
    }

    abortTest();
    const controller = new AbortController();
    testAbortRef.current = controller;
    setTestState({ status: "testing" });

    const payload: LLMConfig = {
      base_url: currentDraft.base_url.trim(),
      model: currentDraft.model.trim(),
      api_key: currentDraft.api_key,
    };

    try {
      const res = await testLlmConnection(payload, controller.signal);
      if (testAbortRef.current !== controller) return;
      testAbortRef.current = null;
      setTestState({ status: "ok", latencyMs: res.latency_ms, model: res.model });
    } catch (e) {
      if (testAbortRef.current !== controller) return;
      testAbortRef.current = null;
      if (e instanceof ApiError && e.code === "ABORTED") return;
      const message =
        e instanceof ApiError
          ? e.code === "NETWORK_ERROR"
            ? err("NETWORK_ERROR")
            : e.message || err(e.code)
          : String(e);
      setTestState({ status: "error", message });
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const validationErrors = validateDraft(editingProvider, currentDraft);
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      return;
    }
    const cleaned: LLMConfig = {
      base_url: currentDraft.base_url.trim(),
      model: currentDraft.model.trim(),
      api_key: currentDraft.api_key,
    };
    if (!onSaveProfile(editingProvider, cleaned)) {
      setSaveFailed(true);
      return;
    }
    abortTest();
    setTestState({ status: "idle" });
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title={t("model.title")}
      onClose={onClose}
      footer={
        <>
          <div className="modal-foot-status">
            <span className={`pill ${IS_DEMO_MODE ? "pill-warn" : "pill-ok"}`}>
              {IS_DEMO_MODE ? t("model.demoBadge") : t("model.localStorageBadge")}
            </span>
          </div>
          <div className="modal-foot-actions">
            <form method="dialog">
              <button type="submit" className="btn">
                {t("modal.cancel")}
              </button>
            </form>
            <button type="submit" form="model-config-form" className="btn btn-primary">
              {t("model.saveAndUse")}
            </button>
          </div>
        </>
      }
    >
      <div className="tip-banner" style={{ marginBottom: 0 }}>
        <Icon name="lock" />
        <div>
          <strong className="privacy-title">{t("model.privacyTitle")}</strong>
          {t("model.privacyDesc")}
        </div>
      </div>

      {onOCR && (
        <div className="ocr-link">
          <span>
            {lang === "zh"
              ? "导入默认使用本地识别。语言模型仅在主动提取或生成模板时接收文字。"
              : "Imports use local OCR. Model extraction and template generation send text on request."}
          </span>
          <button type="button" className="inline-action" onClick={onOCR}>
            {lang === "zh" ? "文字识别设置" : "OCR settings"}
          </button>
        </div>
      )}
      <div className="model-tab-bar" role="tablist" aria-label={t("model.presets")}>
        {LLM_PROVIDER_IDS.map((id) => {
          const meta = PROVIDER_META[id];
          const configured = isProfileConfigured(id, store.profiles[id]);
          const isActive = store.active_provider === id && configured;
          const isSelected = editingProvider === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`model-tab-btn${isSelected ? " selected" : ""}${configured ? " configured" : ""}`}
              title={
                isActive
                  ? t("model.tab.inUse")
                  : configured
                    ? t("model.tab.configuredHint")
                    : t("model.tab.unconfiguredHint")
              }
              onClick={() => handleSelectTab(id)}
            >
              <span>{t(meta.labelKey)}</span>
              {configured && (
                <span
                  className={`model-tab-dot${isActive ? " active" : ""}`}
                  aria-label={isActive ? t("model.tab.inUse") : t("model.tab.configured")}
                />
              )}
            </button>
          );
        })}
      </div>

      <form id="model-config-form" className="modal-form" noValidate onSubmit={handleSave}>
        <div className="model-tab-meta">
          <span
            className="pill"
            data-state={isCurrentActiveConfigured ? "active" : isEditingConfigured ? "ready" : "empty"}
          >
            {isCurrentActiveConfigured
              ? t("model.tab.inUse")
              : isEditingConfigured
                ? t("model.tab.configured")
                : t("model.tab.unconfigured")}
          </span>
          <span className="model-tab-hint">
            {isEditingConfigured ? t("model.tab.switchedTip") : t("model.tab.fillRequiredTip")}
          </span>
        </div>

        <div className="form-field">
          <label htmlFor="cfg-base-url">
            {t("model.baseUrl")}{" "}
            <span className="field-req" aria-hidden>
              *
            </span>
          </label>
          <input
            id="cfg-base-url"
            aria-invalid={Boolean(errors.base_url)}
            aria-describedby={errors.base_url ? "error-base_url" : undefined}
            className={`modal-input${errors.base_url ? " has-error" : ""}`}
            type="url"
            autoComplete="off"
            value={currentDraft.base_url}
            placeholder={currentMeta.baseUrlPlaceholder}
            onChange={(e) => updateDraftField("base_url", e.target.value)}
          />
          {errors.base_url && (
            <span id="error-base_url" className="field-error-text">
              {errors.base_url}
            </span>
          )}
        </div>

        <div className="form-field">
          <label htmlFor="cfg-model-name">
            {t("model.name")}{" "}
            <span className="field-req" aria-hidden>
              *
            </span>
          </label>
          <input
            id="cfg-model-name"
            aria-invalid={Boolean(errors.model)}
            aria-describedby={errors.model ? "error-model" : undefined}
            className={`modal-input${errors.model ? " has-error" : ""}`}
            type="text"
            autoComplete="off"
            value={currentDraft.model}
            placeholder={currentMeta.modelPlaceholder}
            onChange={(e) => updateDraftField("model", e.target.value)}
          />
          {errors.model && (
            <span id="error-model" className="field-error-text">
              {errors.model}
            </span>
          )}
        </div>

        <div className="form-field">
          <label htmlFor="cfg-api-key">
            {editingProvider === "ollama" ? (
              t("model.apiKeyOptional")
            ) : (
              <>
                {t("model.apiKeyRequiredLabel")}{" "}
                <span className="field-req" aria-hidden>
                  *
                </span>
              </>
            )}
          </label>
          <div className="input-with-action">
            <input
              id="cfg-api-key"
              aria-invalid={Boolean(errors.api_key)}
              aria-describedby={errors.api_key ? "error-api_key" : undefined}
              className={`modal-input${errors.api_key ? " has-error" : ""}`}
              type={showKey ? "text" : "password"}
              value={currentDraft.api_key}
              autoComplete="off"
              placeholder={
                editingProvider === "ollama"
                  ? t("model.apiKeyOptionalPlaceholder")
                  : currentMeta.apiKeyPlaceholder
              }
              onChange={(e) => updateDraftField("api_key", e.target.value)}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowKey((v) => !v)}
              aria-label={showKey ? t("model.hideKey") : t("model.showKey")}
            >
              {showKey ? t("model.hideKey") : t("model.showKey")}
            </button>
          </div>
          {errors.api_key && (
            <span id="error-api_key" className="field-error-text">
              {errors.api_key}
            </span>
          )}
        </div>

        <div className="model-test-row">
          <button
            type="button"
            className="btn btn-sm"
            disabled={IS_DEMO_MODE || testState.status === "testing"}
            title={IS_DEMO_MODE ? t("model.demoBadge") : t("model.testBtnTitle")}
            onClick={() => void handleTestConnection()}
          >
            {testState.status === "testing" ? t("model.testing") : t("model.testBtn")}
          </button>

          {saveFailed && (
            <span role="alert" className="model-test-result error">
              {lang === "zh"
                ? "模型档案未保存，原配置仍在使用。请检查浏览器存储后重试。"
                : "Profile not saved. Your previous settings are active. Check browser storage and retry."}
            </span>
          )}
          {!saveFailed && testState.status === "ok" && (
            <span className="model-test-result ok" role="status" aria-live="polite">
              {t("model.testSuccess", { ms: testState.latencyMs })}
            </span>
          )}
          {testState.status === "error" && (
            <span className="model-test-result error" role="alert">
              {t("model.testFailed", { reason: testState.message })}
            </span>
          )}
          {testState.status === "idle" && IS_DEMO_MODE && (
            <span className="model-tab-hint">{t("model.testDemoHint")}</span>
          )}
        </div>
      </form>
    </ModalDialog>
  );
}
