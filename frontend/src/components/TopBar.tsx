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
  return "dark";
}

interface Props {
  templates: TemplatePreset[];
  activeTemplateId: string;
  templateLoading: boolean;
  templateError: boolean;
  llmConfig: LLMConfig;
  canExport: boolean;
  onSelectTemplate: (id: string) => void;
  onRetryTemplates: () => void;
  onOpenModelModal: () => void;
  onOpenSchemaModal: () => void;
  onOpenExportModal: () => void;
  onOpenLocalModal: () => void;
}

export function TopBar({
  templates,
  activeTemplateId,
  templateLoading,
  templateError,
  llmConfig,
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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const modelLabel = `${inferProviderLabel(llmConfig.base_url)} · ${llmConfig.model}`;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <div className="brand">
          <div className="brand-logo">CG</div>
          <span className="brand-title">{t("app.name")}</span>
          <span className="badge-ver">{t("app.version")}</span>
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
            <button className="btn btn-sm" onClick={onRetryTemplates}>
              {t("top.template.retry")}
            </button>
          </div>
        ) : (
          <select
            className="select-control template-select"
            aria-label={t("top.template.aria")}
            disabled={templateLoading || templates.length === 0}
            value={activeTemplateId}
            onChange={(e) => onSelectTemplate(e.target.value)}
          >
            {templateLoading && templates.length === 0 && (
              <option value="">{t("top.template.loading")}</option>
            )}
            {templates.map((tpl) => (
              <option key={tpl.id} value={tpl.id}>
                {lang === "en" ? tpl.name_en : tpl.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="topbar-actions">
        <button
          type="button"
          className="btn btn-model-trigger"
          title={`${t("top.model.title")}: ${modelLabel}`}
          onClick={onOpenModelModal}
        >
          <span aria-hidden>⚡</span>
          <span className="model-trigger-label">{modelLabel}</span>
        </button>

        <button
          type="button"
          className="btn"
          disabled={templates.length === 0}
          title={t("top.schema.title")}
          onClick={onOpenSchemaModal}
        >
          <span aria-hidden>🧩</span>
          <span className="topbar-hide-narrow">{t("top.schema")}</span>
        </button>

        <button
          type="button"
          className="btn btn-primary"
          disabled={!canExport}
          title={t("top.export.title")}
          onClick={onOpenExportModal}
        >
          <span aria-hidden>⬇</span>
          <span>{t("top.export")}</span>
        </button>

        <button
          type="button"
          className={`btn${IS_DEMO_MODE ? " btn-local-highlight" : " btn-ghost"}`}
          title={t("top.local.title")}
          onClick={onOpenLocalModal}
        >
          <span aria-hidden>⌘</span>
          <span className="topbar-hide-narrow">{t("top.local")}</span>
        </button>

        <a className="btn btn-star" href={GITHUB_URL} target="_blank" rel="noopener noreferrer" title={t("top.star.title")}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
            <path d="M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z" />
          </svg>
          <span className="topbar-hide-narrow">{t("top.star")}</span>
        </a>

        <div className="segmented lang-switch" role="group" aria-label={t("top.lang.title")} title={t("top.lang.title")}>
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
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </div>
    </header>
  );
}
