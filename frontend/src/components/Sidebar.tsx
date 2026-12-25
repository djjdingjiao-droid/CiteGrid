import { useRef, useState } from "react";
import { IS_DEMO_MODE } from "../config";
import { countNeedsReview } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, TemplatePreset } from "../types";
import type { ExtractProgress } from "../useDocuments";

interface Props {
  docs: DocState[];
  activeId: string | null;
  templates: TemplatePreset[];
  activeTemplateId: string;
  filterTemplateId: string;
  collapsed: boolean;
  canExtract: boolean;
  extractProgress: ExtractProgress;
  onToggle: () => void;
  onSelect: (id: string) => void;
  onChangeFilter: (filterId: string) => void;
  onSelectDemoTemplate: (templateId: string) => void;
  onChangeDocTemplate: (docId: string, templateId: string) => void;
  onAddFiles: (files: FileList | File[]) => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onExtractAll: () => void;
  onCancelExtract: () => void;
  onOpenLocalModal: () => void;
}

export function Sidebar({
  docs,
  activeId,
  templates,
  activeTemplateId,
  filterTemplateId,
  collapsed,
  canExtract,
  extractProgress,
  onToggle,
  onSelect,
  onChangeFilter,
  onSelectDemoTemplate,
  onChangeDocTemplate,
  onAddFiles,
  onRemove,
  onRetry,
  onExtractAll,
  onCancelExtract,
  onOpenLocalModal,
}: Props) {
  const { lang, t, err, warn } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [overListDrop, setOverListDrop] = useState(false);

  const builtinTemplates = templates.filter((tpl) => tpl.builtin !== false);
  const customTemplates = templates.filter((tpl) => tpl.builtin === false);

  const countByTpl: Record<string, number> = {};
  for (const tpl of templates) countByTpl[tpl.id] = 0;
  for (const d of docs) {
    const tid =
      d.template_id && templates.some((tpl) => tpl.id === d.template_id)
        ? d.template_id
        : activeTemplateId;
    if (tid) countByTpl[tid] = (countByTpl[tid] ?? 0) + 1;
  }

  const visibleDocs =
    IS_DEMO_MODE || filterTemplateId === "all"
      ? docs
      : docs.filter((d) => {
          const tid =
            d.template_id && templates.some((tpl) => tpl.id === d.template_id)
              ? d.template_id
              : activeTemplateId;
          return tid === filterTemplateId;
        });
  const activeFilterTpl = templates.find((tpl) => tpl.id === filterTemplateId);
  const activeFilterLabel = activeFilterTpl
    ? lang === "en"
      ? activeFilterTpl.name_en
      : activeFilterTpl.name
    : "";

  const parsing = docs.filter((d) => d.status === "parsing").length;
  const extractable = docs.filter(
    (d) => d.pages.length > 0 && !d.doc_id.startsWith("local_") && d.status !== "parsing" && d.status !== "extracting",
  ).length;
  const verifiedCount = docs.filter((d) => d.verified).length;
  const progressPct = docs.length > 0 ? Math.round((verifiedCount / docs.length) * 100) : 0;

  return (
    <aside className={`sidebar${collapsed ? " collapsed" : ""}`} aria-label={t("side.aria")} aria-hidden={collapsed}>
      <div className="pane-header">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="pane-title">{t("side.title")}</span>
          <span className="pill pill-info">{t("side.count", { n: docs.length })}</span>
        </div>
        <button className="icon-btn" onClick={onToggle} title={t("side.collapse")} aria-label={t("side.collapse")}>
          ◧
        </button>
      </div>

      <div className="upload-strip">
        {IS_DEMO_MODE && (
          <div className="demo-side-banner">
            <span>{t("demo.sideBanner")}</span>
            {templates.length > 0 && (
              <div className="demo-tpl-switch" role="group" aria-label={t("top.template.aria")}>
                {builtinTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    aria-pressed={tpl.id === activeTemplateId}
                    className={`demo-tpl-btn${tpl.id === activeTemplateId ? " active" : ""}`}
                    onClick={() => onSelectDemoTemplate(tpl.id)}
                  >
                    {lang === "en" ? tpl.name_en : tpl.name}
                  </button>
                ))}
                {customTemplates.length > 0 && (
                  <>
                    <span className="side-filter-group-sep" aria-hidden="true" />
                    {customTemplates.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        aria-pressed={tpl.id === activeTemplateId}
                        className={`demo-tpl-btn${tpl.id === activeTemplateId ? " active" : ""}`}
                        onClick={() => onSelectDemoTemplate(tpl.id)}
                      >
                        {lang === "en" ? tpl.name_en : tpl.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
            <button type="button" className="demo-side-link" onClick={onOpenLocalModal}>
              {t("demo.sideAction")}
            </button>
          </div>
        )}
        <input
          ref={inputRef}
          type="file"
          accept=".pdf,application/pdf"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files) onAddFiles(e.target.files);
            e.target.value = ""; // 允许重复选择同一文件
          }}
        />
        <button
          className="drop-btn"
          style={overListDrop ? { background: "var(--accent-soft)", borderColor: "var(--accent)" } : undefined}
          onClick={() => (IS_DEMO_MODE ? onOpenLocalModal() : inputRef.current?.click())}
          onDragOver={() => setOverListDrop(true)}
          onDragLeave={() => setOverListDrop(false)}
          onDrop={() => setOverListDrop(false)}
        >
          {t("side.import")}
        </button>

        {extractProgress.active ? (
          <div className="extract-progress-row" role="status">
            <span className="extract-progress-text">
              <span className="spinner" aria-hidden />
              {t(
                extractProgress.mode === "incremental"
                  ? "side.incrementalProgress"
                  : "side.extractProgress",
                { done: extractProgress.done, total: extractProgress.total },
              )}
            </span>
            <button className="btn btn-sm btn-cancel" onClick={onCancelExtract}>
              {t("side.extractCancel")}
            </button>
          </div>
        ) : (
          <button
            className="btn btn-sm"
            style={{ justifyContent: "center" }}
            disabled={!canExtract || extractable === 0}
            onClick={onExtractAll}
          >
            {t("side.extractAll")}
          </button>
        )}

        {parsing > 0 && (
          <div className="upload-progress" role="status">
            {t("side.uploading", { done: docs.length - parsing, total: docs.length })}
          </div>
        )}
      </div>

      {!IS_DEMO_MODE && templates.length > 0 && (
        <div className="side-filter-bar" role="group" aria-label={t("side.filterAria")}>
          <button
            type="button"
            aria-pressed={filterTemplateId === "all"}
            className={`side-filter-chip${filterTemplateId === "all" ? " active" : ""}`}
            onClick={() => onChangeFilter("all")}
          >
            <span>{t("side.filterAll")}</span>
            <span className="side-filter-count">{docs.length}</span>
          </button>

          {builtinTemplates.length > 0 && (
            <div className="side-filter-group" role="group" aria-label={t("tpl.group.builtin")}>
              <span className="side-filter-group-label">{t("tpl.group.builtin")}</span>
              {builtinTemplates.map((tpl) => {
                const count = countByTpl[tpl.id] ?? 0;
                const isSelected = filterTemplateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    aria-pressed={isSelected}
                    className={`side-filter-chip${isSelected ? " active" : ""}`}
                    onClick={() => onChangeFilter(tpl.id)}
                  >
                    <span>{lang === "en" ? tpl.name_en : tpl.name}</span>
                    <span className="side-filter-count">{count}</span>
                  </button>
                );
              })}
            </div>
          )}

          {customTemplates.length > 0 && (
            <div className="side-filter-group" role="group" aria-label={t("tpl.group.custom")}>
              <span className="side-filter-group-label">{t("tpl.group.custom")}</span>
              {customTemplates.map((tpl) => {
                const count = countByTpl[tpl.id] ?? 0;
                const isSelected = filterTemplateId === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    aria-pressed={isSelected}
                    className={`side-filter-chip${isSelected ? " active" : ""}`}
                    onClick={() => onChangeFilter(tpl.id)}
                  >
                    <span>{lang === "en" ? tpl.name_en : tpl.name}</span>
                    <span className="side-filter-count">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="doc-list">
        {docs.length === 0 ? (
          <div className="doc-empty">{t("side.empty")}</div>
        ) : visibleDocs.length === 0 ? (
          <div className="doc-empty">{t("side.filterEmpty", { name: activeFilterLabel })}</div>
        ) : null}
        {visibleDocs.map((d) => {
          const warnCount = countNeedsReview(d);
          return (
            <div
              key={d.doc_id}
              className={`doc-item${d.doc_id === activeId ? " active" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(d.doc_id)}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  onSelect(d.doc_id);
                }
              }}
            >
              <div className="doc-item-top">
                <div className="doc-name filename" title={d.filename}>
                  <span>{d.filename}</span>
                </div>
                <button
                  className="doc-del"
                  title={t("side.delete")}
                  aria-label={`${t("side.delete")}: ${d.filename}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(d.doc_id);
                  }}
                >
                  ✕
                </button>
              </div>
              <div className="doc-meta">
                <div className="doc-meta-left">
                  {d.verified ? (
                    <span className="pill pill-ok">{t("side.verified")}</span>
                  ) : d.status === "extracted" && warnCount > 0 ? (
                    <span className="pill pill-warn">{t("side.needsReviewShort", { n: warnCount })}</span>
                  ) : (
                    <span className={`pill ${statusPill(d.status)}`}>
                      {(d.status === "parsing" || d.status === "extracting") && <span className="spinner" aria-hidden />}
                      {t(`status.${d.status}`)}
                    </span>
                  )}
                  {!IS_DEMO_MODE && templates.length > 0 && (
                    <select
                      className="doc-tpl-select"
                      value={
                        d.template_id && templates.some((tpl) => tpl.id === d.template_id)
                          ? d.template_id
                          : activeTemplateId
                      }
                      aria-label={t("side.templateAria", { name: d.filename })}
                      title={t("side.templateTitle")}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      onChange={(e) => onChangeDocTemplate(d.doc_id, e.target.value)}
                    >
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
                    </select>
                  )}
                </div>
                {d.page_count > 0 && <span>{t("side.pages", { n: d.page_count })}</span>}
              </div>
              {d.status === "error" && (
                <div className="doc-error">
                  <span>{err(d.error)}</span>
                  <button
                    className="btn btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (d.error === "UNSUPPORTED_FILE") onRemove(d.doc_id);
                      else onRetry(d.doc_id);
                    }}
                  >
                    {d.error === "UNSUPPORTED_FILE" ? t("side.dismiss") : t("side.retry")}
                  </button>
                </div>
              )}
              {d.warnings.map((w, i) => (
                <div key={`${w.code}-${i}`} className="doc-warning">
                  ⚠ {warn(w)}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <div className="progress-label">
          <span>{t("side.reviewProgress")}</span>
          <strong>
            {verifiedCount} / {docs.length}
          </strong>
        </div>
        <div className="progress-bar" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
          <div className="progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.4 }}>{t("side.privacy")}</div>
      </div>
    </aside>
  );
}

function statusPill(s: DocState["status"]): string {
  switch (s) {
    case "parsed":
      return "pill-muted";
    case "extracted":
      return "pill-ok";
    case "error":
      return "pill-danger";
    case "parsing":
    case "extracting":
      return "pill-info";
    default:
      return "pill-muted";
  }
}
