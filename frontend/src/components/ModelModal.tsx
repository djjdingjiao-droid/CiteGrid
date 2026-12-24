import { useEffect, useState } from "react";
import { IS_DEMO_MODE } from "../config";
import { DEFAULT_LLM_CONFIG } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { LLMConfig } from "../types";
import { ModalDialog } from "./ModalDialog";

interface Preset {
  id: string;
  label: string;
  base_url: string;
  model: string;
}

const MODEL_PRESETS: Preset[] = [
  { id: "ollama", label: "🦙 Ollama", base_url: "http://localhost:11434/v1", model: "qwen2.5:14b" },
  { id: "deepseek", label: "🐋 DeepSeek", base_url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { id: "openai", label: "⚡ OpenAI", base_url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  {
    id: "gemini",
    label: "✦ Gemini",
    base_url: "https://generativelanguage.googleapis.com/v1beta/openai/",
    model: "gemini-2.5-flash",
  },
];

interface Props {
  open: boolean;
  config: LLMConfig;
  onClose: () => void;
  onSave: (next: LLMConfig) => void;
}

export function ModelModal({ open, config, onClose, onSave }: Props) {
  const { t } = useI18n();
  const [baseUrl, setBaseUrl] = useState(config.base_url);
  const [model, setModel] = useState(config.model);
  const [apiKey, setApiKey] = useState(config.api_key);
  const [showKey, setShowKey] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBaseUrl(config.base_url);
    setModel(config.model);
    setApiKey(config.api_key);
    setShowKey(false);
  }, [open, config]);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      base_url: baseUrl.trim() || DEFAULT_LLM_CONFIG.base_url,
      model: model.trim() || DEFAULT_LLM_CONFIG.model,
      api_key: apiKey,
    });
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title={t("model.title")}
      onClose={onClose}
      footer={
        <>
          <span className={`pill ${IS_DEMO_MODE ? "pill-warn" : "pill-ok"}`}>
            {IS_DEMO_MODE ? t("model.demoBadge") : t("model.localStorageBadge")}
          </span>
          <div className="modal-foot-actions">
            <form method="dialog">
              <button type="submit" className="btn">
                {t("modal.cancel")}
              </button>
            </form>
            <button type="submit" form="model-config-form" className="btn btn-primary">
              {t("model.save")}
            </button>
          </div>
        </>
      }
    >
      <div className="tip-banner" style={{ marginBottom: 0 }}>
        <span aria-hidden>🔒</span>
        <div>
          <strong>{t("model.privacyTitle")}</strong>
          {t("model.privacyDesc")}
        </div>
      </div>

      <form id="model-config-form" className="modal-form" onSubmit={handleSave}>
        <div className="form-field">
          <span className="form-label">{t("model.presets")}</span>
          <div className="preset-row">
            {MODEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setBaseUrl(p.base_url);
                  setModel(p.model);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="form-field">
          <label htmlFor="cfg-base-url">{t("model.baseUrl")}</label>
          <input
            id="cfg-base-url"
            className="modal-input"
            type="text"
            value={baseUrl}
            placeholder="http://localhost:11434/v1"
            onChange={(e) => setBaseUrl(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label htmlFor="cfg-model-name">{t("model.name")}</label>
          <input
            id="cfg-model-name"
            className="modal-input"
            type="text"
            value={model}
            placeholder="qwen2.5:14b"
            onChange={(e) => setModel(e.target.value)}
          />
        </div>

        <div className="form-field">
          <label htmlFor="cfg-api-key">{t("model.apiKey")}</label>
          <div className="input-with-action">
            <input
              id="cfg-api-key"
              className="modal-input"
              type={showKey ? "text" : "password"}
              value={apiKey}
              autoComplete="off"
              placeholder="sk-..."
              onChange={(e) => setApiKey(e.target.value)}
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
        </div>
      </form>
    </ModalDialog>
  );
}
