import { canExtract as readyToExtract, isV2, reviewCount } from "../resultReducer";
import { BatchAction } from "./BatchDialog";
import type { BatchTool } from "../useApplyBatch";
import { ImportMode, type Imports } from "./ImportTools";
import { Icon } from "./Icon";
import { IS_DEMO_MODE } from "../config";
import { countNeedsReview } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, TemplatePreset } from "../types";
import type { ExtractProgress } from "../useDocuments";

interface Props {
  imports?: Imports;
  batch?: BatchTool;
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
  onImport: () => void;
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
  onExtractAll: () => void;
  onCancelExtract: () => void;
  onOpenLocalModal: () => void;
}

export function Sidebar({
  imports,
  docs,
  activeId,
  templates,
  activeTemplateId,
  filterTemplateId,
  collapsed,
  canExtract,
  batch,
  extractProgress,
  onToggle,
  onSelect,
  onChangeFilter,
  onSelectDemoTemplate,
  onChangeDocTemplate,
  onImport,
  onRemove,
  onRetry,
  onExtractAll,
  onCancelExtract,
  onOpenLocalModal,
}: Props) {
  const { lang, t, err, warn } = useI18n();
  const zh = lang === "zh";

  const builtinTemplates = templates.filter((tpl) => tpl.builtin !== false);
  const customTemplates = templates.filter((tpl) => tpl.builtin === false);

  const countByTpl: Record<string, number> = {};
  for (const tpl of templates) countByTpl[tpl.id] = 0;
  for (const d of docs) {
    const tid =
      d.template_id && templates.some((tpl) => tpl.id === d.template_id)
        ? d.template_id
        : isV2(d)
          ? ""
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
              : isV2(d)
                ? ""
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
  const extractable = docs.filter((d) => readyToExtract(d) && !d.doc_id.startsWith("local_")).length;
  const verifiedCount = docs.filter((d) => d.verified).length;
  const progressPct = docs.length > 0 ? Math.round((verifiedCount / docs.length) * 100) : 0;

  return (
    <aside
      className={`sidebar${collapsed ? " collapsed" : ""}`}
      aria-label={t("side.aria")}
      aria-hidden={collapsed}
      inert={collapsed}
    >
      <div className="pane-header">
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="pane-title">{t("side.title")}</span>
          <span className="pill pill-info">{t("side.count", { n: docs.length })}</span>
        </div>
        <button
          className="icon-btn"
          onClick={onToggle}
          title={t("side.collapse")}
          aria-label={t("side.collapse")}
        >
          <Icon name="sidebar" size={18} />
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
        {!IS_DEMO_MODE && (
          <>
            <button className="drop-btn" onClick={onImport}>
              <Icon name="add" />{" "}
              {imports?.enabled ? (zh ? "导入文档" : "Import documents") : t("side.import")}
            </button>

            {imports?.enabled && !docs.length && (
              <details className="first-import-options">
                <summary>{zh ? "导入选项" : "Import options"}</summary>
                <ImportMode imports={imports} />
              </details>
            )}
            {imports?.enabled && docs.length > 0 && (
              <div className="import-options">
                <ImportMode imports={imports} />
                {imports.checked.size > 0 && (
                  <button className="btn btn-sm" onClick={() => imports.setChecked(new Set())}>
                    {zh ? "取消勾选" : "Clear"} {imports.checked.size}
                  </button>
                )}
              </div>
            )}
            {imports?.canMerge && (
              <button className="btn btn-sm" onClick={imports.openMerge}>
                <Icon name="files" />
                {zh ? "合并为一份" : "Combine images"} ({imports.selected.length})
              </button>
            )}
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
                <Icon name="extract" />{" "}
                {imports?.checked.size ? (zh ? "提取勾选文档" : "Extract selected") : t("side.extractAll")}
              </button>
            )}

            {batch && <BatchAction batch={batch} />}
            {parsing > 0 && (
              <div className="upload-progress" role="status">
                {t("side.uploading", { done: docs.length - parsing, total: docs.length })}
              </div>
            )}
          </>
        )}
      </div>

      {!IS_DEMO_MODE && templates.length > 0 && (
        <label className="queue-filter">
          <Icon name="filter" size={15} />
          <select
            className="select-control"
            aria-label={t("side.filterAria")}
            value={filterTemplateId}
            onChange={(e) => onChangeFilter(e.target.value)}
          >
            <option value="all">
              {t("side.filterAll")} ({docs.length})
            </option>
            {[builtinTemplates, customTemplates].map(
              (group, i) =>
                group.length > 0 && (
                  <optgroup key={i} label={t(i ? "tpl.group.custom" : "tpl.group.builtin")}>
                    {group.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {lang === "en" ? tpl.name_en : tpl.name} ({countByTpl[tpl.id]})
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </select>
        </label>
      )}

      <div className="doc-list">
        {docs.length === 0 ? (
          <div className="doc-empty">
            <Icon name="files" size={25} />
            {t("side.empty")}
          </div>
        ) : visibleDocs.length === 0 ? (
          <div className="doc-empty">{t("side.filterEmpty", { name: activeFilterLabel })}</div>
        ) : null}
        {visibleDocs.map((d) => {
          const warnCount = isV2(d) ? reviewCount(d) : countNeedsReview(d);
          const readState = d.active_job_id
            ? zh
              ? "识别中"
              : "Reading"
            : d.sourceStatus === "partial" || d.run_state === "partial"
              ? zh
                ? "部分成功"
                : "Partial"
              : d.sourceStatus === "failed"
                ? d.pages.some((p) => p.status === "cancelled")
                  ? zh
                    ? "已取消"
                    : "Cancelled"
                  : zh
                    ? "识别失败"
                    : "Failed"
                : d.sourceStatus === "preview_ready"
                  ? zh
                    ? "仅预览"
                    : "Preview"
                  : null;
          return (
            <div
              key={d.doc_id}
              className={`doc-item${d.doc_id === activeId ? " active" : ""}`}
              role="group"
              aria-label={d.filename}
              onClick={() => onSelect(d.doc_id)}
            >
              <div className="doc-item-top">
                {imports?.enabled && d.kind ? (
                  <input
                    type="checkbox"
                    checked={imports.checked.has(d.doc_id)}
                    aria-label={(zh ? "勾选 " : "Select ") + d.filename}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => imports.toggle(d.doc_id)}
                  />
                ) : (
                  <Icon name="file" size={17} />
                )}
                <button className="doc-name filename" title={d.filename} aria-current={d.doc_id === activeId}>
                  <span>{d.filename}</span>
                </button>
                <button
                  className="doc-del"
                  title={t("side.delete")}
                  aria-label={`${t("side.delete")}: ${d.filename}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(d.doc_id);
                  }}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
              <div className="doc-meta">
                <div className="doc-meta-left">
                  {readState ? (
                    <span className={"pill " + (d.active_job_id ? "pill-info" : "pill-warn")}>
                      {readState}
                    </span>
                  ) : d.verified ? (
                    <span className="pill pill-ok">{t("side.verified")}</span>
                  ) : d.status === "extracted" && warnCount > 0 ? (
                    <span className="pill pill-warn">{t("side.needsReviewShort", { n: warnCount })}</span>
                  ) : (
                    <span className={`pill ${statusPill(d.status)}`}>
                      {(d.status === "parsing" || d.status === "extracting") && (
                        <span className="spinner" aria-hidden />
                      )}
                      {isV2(d) && d.status === "parsed" ? (zh ? "待提取" : "Ready") : t(`status.${d.status}`)}
                    </span>
                  )}
                  {!IS_DEMO_MODE && templates.length > 0 && (
                    <select
                      className="doc-tpl-select"
                      value={
                        d.template_id && templates.some((tpl) => tpl.id === d.template_id)
                          ? d.template_id
                          : isV2(d)
                            ? ""
                            : activeTemplateId
                      }
                      aria-label={t("side.templateAria", { name: d.filename })}
                      title={t("side.templateTitle")}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                      onChange={(e) => onChangeDocTemplate(d.doc_id, e.target.value)}
                    >
                      {!d.template_id && isV2(d) && (
                        <option disabled value="">
                          {zh ? "未指定模板" : "No template"}
                        </option>
                      )}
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
                  <span>{d.uploadError ?? err(d.error)}</span>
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
              {d.uploadError && d.status !== "error" && <div className="doc-error">{d.uploadError}</div>}
              {d.warnings
                .filter((w) => w.code !== "BLANK_PAGE")
                .slice(0, 1)
                .map((w, i) => (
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
        <div
          className="progress-bar"
          role="progressbar"
          aria-label={t("side.reviewProgress")}
          aria-valuenow={progressPct}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className="progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
        <div className="privacy-note">
          <Icon name="lock" size={13} />
          {t("side.privacy")}
        </div>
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
