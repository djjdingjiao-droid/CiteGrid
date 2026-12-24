import { useRef, useState } from "react";
import { IS_DEMO_MODE } from "../config";
import { countNeedsReview } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState } from "../types";
import type { ExtractProgress } from "../useDocuments";

interface Props {
  docs: DocState[];
  activeId: string | null;
  collapsed: boolean;
  canExtract: boolean;
  extractProgress: ExtractProgress;
  onToggle: () => void;
  onSelect: (id: string) => void;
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
  collapsed,
  canExtract,
  extractProgress,
  onToggle,
  onSelect,
  onAddFiles,
  onRemove,
  onRetry,
  onExtractAll,
  onCancelExtract,
  onOpenLocalModal,
}: Props) {
  const { t, err, warn } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const [overListDrop, setOverListDrop] = useState(false);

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
              {t("side.extractProgress", { done: extractProgress.done, total: extractProgress.total })}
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

      <div className="doc-list">
        {docs.length === 0 && <div className="doc-empty">{t("side.empty")}</div>}
        {docs.map((d) => {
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
