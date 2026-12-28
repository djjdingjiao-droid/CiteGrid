import { Icon } from "./Icon";
import { useEffect, useState } from "react";
import { IS_DEMO_MODE } from "../config";
import { inferProviderLabel } from "../fieldUtils";
import { GITHUB_URL, useI18n } from "../i18n";
import type { LLMConfig, TemplatePreset } from "../types";

type Theme = "dark" | "light";
const THEME_KEY = "citegrid_theme";

function initialTheme(): Theme {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    /* ignore */
  }
  return "light";
}

interface Props {
  templates: TemplatePreset[];
  activeTemplateId: string;
  activeFieldCount: number;
  isSchemaCustomized: boolean;
  templateLoading: boolean;
  templateError: boolean;
  llmConfig: LLMConfig;
  llmConfigured: boolean;
  canExport: boolean;
  onSelectTemplate: (templateId: string) => void;
  onRetryTemplates: () => void;
  onOpenModelModal: () => void;
  onOpenSchemaModal: () => void;
  onOpenExportModal: () => void;
  onOpenLocalModal: () => void;
}

export function TopBar({
  templates,
  activeTemplateId,
  activeFieldCount,
  isSchemaCustomized,
  templateLoading,
  templateError,
  llmConfig,
  llmConfigured,
  canExport,
  onSelectTemplate,
  onRetryTemplates,
  onOpenModelModal,
  onOpenSchemaModal,
  onOpenExportModal,
  onOpenLocalModal,
}: Props) {
  const { lang, setLang, t } = useI18n();
  const [theme, setTheme] = useState<Theme>(initialTheme);

  const builtinTemplates = templates.filter((tpl) => tpl.builtin !== false);
  const customTemplates = templates.filter((tpl) => tpl.builtin === false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const modelLabel = llmConfigured
    ? `${inferProviderLabel(llmConfig.base_url)} · ${llmConfig.model}`
    : t("top.model.unconfigured");

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <img className="brand-logo" src={import.meta.env.CITEGRID_EMBEDDED_DEMO?.logo ?? import.meta.env.BASE_URL + "favicon.svg"} alt="" />
          <span className="brand-title">{t("app.name")}</span>
          {IS_DEMO_MODE && (
            <button
              type="button"
              className="btn-demo-badge"
              title={t("top.demoBadge.title")}
              onClick={onOpenLocalModal}
            >
              {t("top.demoBadge")}
            </button>
          )}
        </div>

        <div className="divider-v" />

        {templateError ? (
          <div className="template-error">
            <span className="pill pill-danger">{t("top.template.error")}</span>
            <button type="button" className="btn btn-sm" onClick={onRetryTemplates}>
              {t("top.template.retry")}
            </button>
          </div>
        ) : (
          <div className="topbar-tpl-controls">
            <span className="template-label">{t("top.template.label")}</span>
            <select
              className="select-control template-select"
              value={activeTemplateId}
              disabled={templateLoading || templates.length === 0}
              aria-label={t("top.template.aria")}
              title={t("top.template.aria")}
              onChange={(e) => onSelectTemplate(e.target.value)}
            >
              {templateLoading && templates.length === 0 ? (
                <option value="">{t("top.template.loading")}</option>
              ) : (
                <>
                  {builtinTemplates.length > 0 && (
                    <optgroup label={t("tpl.group.builtin")}>
                      {builtinTemplates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {lang === "en" ? tpl.name_en : tpl.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {customTemplates.length > 0 && (
                    <optgroup label={t("tpl.group.custom")}>
                      {customTemplates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {lang === "en" ? tpl.name_en : tpl.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </>
              )}
            </select>

            <button
              type="button"
              className="btn btn-ghost schema-pill-btn" aria-label={t("top.schemaPill.title")}
              disabled={templateLoading || templates.length === 0}
              title={t("top.schemaPill.title")}
              onClick={onOpenSchemaModal}
            >
              <Icon name="schema" />
              <span className="schema-pill-label topbar-hide-narrow">{t("top.schema")}</span>
              <span className="schema-pill-count">{activeFieldCount}</span>
              {isSchemaCustomized && (
                <span
                  className="schema-pill-dot"
                  title={t("schema.customizedBadge")}
                  aria-label={t("schema.customizedBadge")}
                />
              )}
            </button>
          </div>
        )}
      </div>

      <div className="topbar-actions">
        {!IS_DEMO_MODE && <>
        <button
          type="button"
          className="btn btn-ghost btn-model-trigger" aria-label={modelLabel}
          title={`${t("top.model.title")}: ${modelLabel}`}
          onClick={onOpenModelModal}
        >
          <Icon name="model" />
          <span className="model-trigger-label">{modelLabel}</span>
        </button>

        <div className="divider-v" />
        </>}
        <button
          type="button"
          className="icon-btn" aria-label={t("top.local")}
          title={t("top.local.title")}
          onClick={onOpenLocalModal}
        >
          <Icon name="terminal" size={18} />
        </button>

        <a className="icon-btn btn-star" aria-label={t("top.star.title")} href={GITHUB_URL} target="_blank" rel="noopener noreferrer" title={t("top.star.title")}>
          <Icon name="star" size={18} />
        </a>

        <div className="lang-switch" role="group" aria-label={t("top.lang.title")} title={t("top.lang.title")}>
          <button className={lang === "en" ? "active" : ""} aria-pressed={lang === "en"} onClick={() => setLang("en")}>
            EN
          </button>
          <button className={lang === "zh" ? "active" : ""} aria-pressed={lang === "zh"} onClick={() => setLang("zh")}>
            中文
          </button>
        </div>

        <button
          className="icon-btn"
          onClick={() => setTheme((v) => (v === "dark" ? "light" : "dark"))}
          title={t("top.theme.title")}
          aria-label={t("top.theme.aria")}
        >
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>
        <button
          type="button"
          className="btn btn-primary export-trigger" aria-label={t("top.export")}
          disabled={!canExport}
          title={t("top.export.title")}
          onClick={onOpenExportModal}
        >
          <Icon name="download" />
          <span>{t("top.export")}</span>
        </button>
      </div>
    </header>
  );
}
