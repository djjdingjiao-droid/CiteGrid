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
          <svg
            className="brand-logo"
            viewBox="0 0 128 128"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="brand-cg-bg" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#3cb8f6" />
                <stop offset="50%" stopColor="#5092f3" />
                <stop offset="100%" stopColor="#666ef3" />
              </linearGradient>
              <radialGradient id="brand-cg-glow" cx="75" cy="53" r="19" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#bae6fd" stopOpacity="0.85" />
                <stop offset="55%" stopColor="#7dd3fc" stopOpacity="0.32" />
                <stop offset="100%" stopColor="#7dd3fc" stopOpacity="0" />
              </radialGradient>
            </defs>
            <rect width="128" height="128" rx="30" fill="url(#brand-cg-bg)" />
            <circle cx="75" cy="53" r="19" fill="url(#brand-cg-glow)" />
            <path
              d="M99 48V37C99 31.7533 94.7467 27.5 89.5 27.5H38.5C33.2533 27.5 29 31.7533 29 37V91C29 96.2467 33.2533 100.5 38.5 100.5H89.5C94.7467 100.5 99 96.2467 99 91V80"
              stroke="#ffffff"
              strokeWidth="11"
              strokeLinecap="butt"
              strokeLinejoin="round"
            />
            <rect x="45" y="45" width="16" height="16" rx="3.5" fill="#ffffff" />
            <rect x="45" y="67" width="16" height="16" rx="3.5" fill="#ffffff" />
            <rect x="67" y="67" width="16" height="16" rx="3.5" fill="#ffffff" />
            <rect x="67" y="45" width="16" height="16" rx="3.5" fill="#dff7ff" />
          </svg>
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
            <button type="button" className="btn btn-sm" onClick={onRetryTemplates}>
              {t("top.template.retry")}
            </button>
          </div>
        ) : (
          <div className="topbar-tpl-controls">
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
              className="schema-pill-btn"
              disabled={templateLoading || templates.length === 0}
              title={t("top.schemaPill.title")}
              onClick={onOpenSchemaModal}
            >
              <span aria-hidden="true">🧩</span>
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
