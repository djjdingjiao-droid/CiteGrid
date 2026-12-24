import { useEffect, useRef, useState } from "react";
import {
  countNeedsReview,
  emptyFieldResult,
  formatBBox,
  formatCitationSummary,
  formatFieldValue,
  isFieldNeedsReview,
} from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, FieldResult, FieldType, SchemaField } from "../types";
import { SummaryGrid } from "./SummaryGrid";

export type DataViewMode = "form" | "grid";

interface Props {
  docs: DocState[];
  activeDoc: DocState | null;
  schema: SchemaField[];
  templateName: string;
  viewMode: DataViewMode;
  filterWarningsOnly: boolean;
  activeFieldKey: string | null;
  canExtract: boolean;
  onChangeView: (mode: DataViewMode) => void;
  onToggleFilterWarnings: () => void;
  onJumpNextWarning: () => void;
  onSelectField: (fieldKey: string, citationIndex?: number) => void;
  onSelectDocCell: (docId: string, fieldKey?: string) => void;
  onUpdateField: (docId: string, fieldKey: string, rawText: string, type: FieldType) => void;
  onConfirmField: (docId: string, fieldKey: string) => void;
  onRestoreField: (docId: string, fieldKey: string) => void;
  onExtractDoc: (docId: string) => void;
  onCancelExtract: () => void;
  onRetryDoc: (docId: string) => void;
  onToggleVerified: () => void;
  onApproveAndNext: () => void;
  onExpandGrid: () => void;
}

export function DataPane({
  docs,
  activeDoc,
  schema,
  templateName,
  viewMode,
  filterWarningsOnly,
  activeFieldKey,
  canExtract,
  onChangeView,
  onToggleFilterWarnings,
  onJumpNextWarning,
  onSelectField,
  onSelectDocCell,
  onUpdateField,
  onConfirmField,
  onRestoreField,
  onExtractDoc,
  onCancelExtract,
  onRetryDoc,
  onToggleVerified,
  onApproveAndNext,
  onExpandGrid,
}: Props) {
  const { t, err } = useI18n();
  const citeCycleRef = useRef<Record<string, number>>({});

  const warnCount = activeDoc ? countNeedsReview(activeDoc) : 0;
  const activeField: FieldResult | undefined =
    activeDoc && activeFieldKey ? activeDoc.fields[activeFieldKey] : undefined;
  const activeCiteSummary = formatCitationSummary(activeField);

  const visibleFields =
    activeDoc && filterWarningsOnly
      ? schema.filter((col) => isFieldNeedsReview(activeDoc.fields[col.key]))
      : schema;

  const canReextract =
    activeDoc !== null &&
    canExtract &&
    activeDoc.pages.length > 0 &&
    !activeDoc.doc_id.startsWith("local_") &&
    activeDoc.status !== "parsing";

  const handleCitationClick = (fieldKey: string, f: FieldResult) => {
    if (f.citations.length === 0) {
      onSelectField(fieldKey, 0);
      return;
    }
    const prev = citeCycleRef.current[fieldKey] ?? -1;
    const nextIdx = activeFieldKey === fieldKey ? (prev + 1) % f.citations.length : 0;
    citeCycleRef.current[fieldKey] = nextIdx;
    onSelectField(fieldKey, nextIdx);
  };

  return (
    <section id="data-pane" className="data-pane" aria-label={t("data.aria")}>
      <div className="pane-header">
        <div className="segmented" role="tablist" aria-label={t("data.view.aria")}>
          <button
            role="tab"
            aria-selected={viewMode === "form"}
            className={viewMode === "form" ? "active" : ""}
            onClick={() => onChangeView("form")}
          >
            {t("data.view.form")}
          </button>
          <button
            role="tab"
            aria-selected={viewMode === "grid"}
            className={viewMode === "grid" ? "active" : ""}
            onClick={() => onChangeView("grid")}
          >
            {t("data.view.grid")}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {activeDoc && renderDocStatusPill(activeDoc, warnCount, t)}
          {activeDoc?.status === "extracting" ? (
            <button className="btn btn-sm btn-cancel" onClick={onCancelExtract}>
              {t("side.extractCancel")}
            </button>
          ) : (
            canReextract && (
              <button
                className="btn btn-sm"
                title={t("data.reextract.title")}
                onClick={() => onExtractDoc(activeDoc.doc_id)}
              >
                {t("data.reextract")}
              </button>
            )
          )}
        </div>
      </div>

      {viewMode === "form" ? (
        <>
          <div className="sub-bar">
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <button
                className={`btn btn-sm btn-toggle${filterWarningsOnly ? " active" : ""}`}
                aria-pressed={filterWarningsOnly}
                disabled={!activeDoc}
                onClick={onToggleFilterWarnings}
              >
                {t("data.filterReview", { n: warnCount })}
              </button>
              <button
                className="btn btn-sm"
                disabled={docs.length === 0}
                onClick={onJumpNextWarning}
              >
                {t("data.nextReview")}
              </button>
            </div>
            <span className="sub-bar-hint">{t("data.shortcutHint")}</span>
          </div>

          <div className="data-body">
            {!activeDoc ? (
              <div className="data-empty">{t("data.empty.noDoc")}</div>
            ) : schema.length === 0 ? (
              <div className="data-empty">{t("data.empty.noSchema")}</div>
            ) : activeDoc.status === "parsing" ? (
              <div className="data-empty">
                <span className="spinner" aria-hidden /> {t("data.empty.parsing")}
              </div>
            ) : activeDoc.status === "extracting" ? (
              <div className="data-empty">
                <span className="spinner" aria-hidden /> {t("data.empty.extracting")}
              </div>
            ) : activeDoc.status === "error" ? (
              <div className="data-empty data-empty-error">
                <strong>{t("data.empty.errorTitle")}</strong>
                <p>{err(activeDoc.error)}</p>
                {activeDoc.error !== "UNSUPPORTED_FILE" && (
                  <button className="btn btn-sm" onClick={() => onRetryDoc(activeDoc.doc_id)}>
                    {t("side.retry")}
                  </button>
                )}
              </div>
            ) : activeDoc.status === "parsed" && Object.keys(activeDoc.fields).length === 0 ? (
              <div className="data-empty">
                <p>
                  {t("data.empty.parsed", {
                    pages: activeDoc.page_count,
                    blocks: activeDoc.blocks.length,
                  })}
                </p>
                <button
                  className="btn btn-primary"
                  disabled={!canExtract}
                  onClick={() => onExtractDoc(activeDoc.doc_id)}
                >
                  {t("data.startExtract")}
                </button>
              </div>
            ) : (
              <>
                <div className={`tip-banner${warnCount > 0 ? " warn" : ""}`}>
                  <span aria-hidden>{warnCount > 0 ? "⚠️" : "🎯"}</span>
                  <div>{warnCount > 0 ? t("data.banner.warn") : t("data.banner.tip")}</div>
                </div>

                {visibleFields.length === 0 ? (
                  <div className="data-empty">{t("data.empty.noReview")}</div>
                ) : (
                  <div className="field-list">
                    {visibleFields.map((col) => {
                      const f = activeDoc.fields[col.key] ?? emptyFieldResult();
                      const isActive = activeFieldKey === col.key;
                      const needsReview = isFieldNeedsReview(f);
                      const cite = formatCitationSummary(f);
                      const displayVal = formatFieldValue(f.value);
                      const isEmpty = f.not_found || displayVal === "";
                      const placeholder = isEmpty
                        ? t("data.field.placeholderEmpty")
                        : col.type === "List"
                          ? t("data.field.placeholderList")
                          : t("data.field.placeholder");

                      return (
                        <div
                          key={col.key}
                          className={`field-card${isActive ? " active" : ""}${needsReview ? " needs-review" : ""}${isEmpty ? " not-found" : ""}`}
                          data-key={col.key}
                          onClick={() => onSelectField(col.key)}
                        >
                          <div className="field-top">
                            <span className="field-label">
                              {col.label} <span className="field-type">{col.type}</span>
                            </span>
                            <div className="field-badges">
                              {f.citations.length > 0 ? (
                                <button
                                  type="button"
                                  className={`cite-chip${cite.isMulti ? " multi" : ""}`}
                                  title={t("data.cite.title", { coords: formatBBox(f.citations[0].bbox) })}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleCitationClick(col.key, f);
                                  }}
                                >
                                  {cite.pages} · {cite.blocks}
                                  {cite.isMulti ? ` (${t("data.cite.multi")})` : ""}
                                </button>
                              ) : (
                                <span className="cite-chip none">{t("data.cite.none")}</span>
                              )}
                              {renderConfBadge(f, needsReview, t)}
                            </div>
                          </div>

                          <FieldInput
                            key={`${activeDoc.doc_id}:${col.key}`}
                            className={`field-input${isEmpty ? " is-empty" : ""}`}
                            type={col.type}
                            value={f.value}
                            placeholder={placeholder}
                            ariaLabel={col.label}
                            onFocus={() => onSelectField(col.key)}
                            onClick={() => onSelectField(col.key)}
                            onCommit={(raw) => onUpdateField(activeDoc.doc_id, col.key, raw, col.type)}
                          />

                          {(needsReview || f.edited) && (
                            <div className="field-meta-row">
                              {needsReview ? (
                                <>
                                  <span className="field-warn-text">
                                    ⚠ {f.warning || t("data.field.needsReviewPct", { pct: Math.round(f.confidence * 100) })}
                                  </span>
                                  <button
                                    type="button"
                                    className="inline-action ok"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onConfirmField(activeDoc.doc_id, col.key);
                                    }}
                                  >
                                    {t("data.field.confirm")}
                                  </button>
                                </>
                              ) : (
                                <>
                                  <span className="field-audit-text">
                                    {t("data.field.aiOrig", {
                                      val: formatFieldValue(f.original_value) || t("data.field.emptyVal"),
                                    })}
                                  </span>
                                  <button
                                    type="button"
                                    className="inline-action"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onRestoreField(activeDoc.doc_id, col.key);
                                    }}
                                  >
                                    {t("data.field.restore")}
                                  </button>
                                </>
                              )}
                            </div>
                          )}

                          {needsReview && f.edited && (
                            <div className="field-meta-row">
                              <span className="field-audit-text">
                                {t("data.field.aiOrig", {
                                  val: formatFieldValue(f.original_value) || t("data.field.emptyVal"),
                                })}
                              </span>
                              <button
                                type="button"
                                className="inline-action"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRestoreField(activeDoc.doc_id, col.key);
                                }}
                              >
                                {t("data.field.restore")}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="sub-bar">
            <span className="sub-bar-hint">{t("grid.hint")}</span>
            <button className="btn btn-sm" onClick={onExpandGrid}>
              {t("grid.expand")}
            </button>
          </div>
          <div className="data-body">
            <SummaryGrid
              docs={docs}
              activeDocId={activeDoc?.doc_id ?? null}
              activeFieldKey={activeFieldKey}
              schema={schema}
              templateName={templateName}
              onSelectCell={onSelectDocCell}
              onCommitEdit={onUpdateField}
            />
          </div>
        </>
      )}

      <div className="data-footer">
        <div className="cite-status">
          {activeField && activeField.citations.length > 0
            ? t("data.cite.footer", {
                pages: activeCiteSummary.pages,
                blocks: activeCiteSummary.blocks,
                coords: formatBBox(activeField.citations[0].bbox),
              })
            : t("data.cite.footerNone")}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button className="btn btn-sm" disabled={!activeDoc} onClick={onToggleVerified}>
            {activeDoc?.verified ? t("data.verify.unmark") : t("data.verify.mark")}
          </button>
          <button
            className="btn btn-ok"
            disabled={!activeDoc}
            title={t("data.verify.nextTitle")}
            onClick={onApproveAndNext}
          >
            {t("data.verify.next")} <kbd>⌘↵</kbd>
          </button>
        </div>
      </div>
    </section>
  );
}

function renderDocStatusPill(doc: DocState, warnCount: number, t: ReturnType<typeof useI18n>["t"]) {
  if (doc.verified) return <span className="pill pill-ok">{t("data.status.verified")}</span>;
  if (doc.status === "parsing") return <span className="pill pill-info">{t("data.status.parsing")}</span>;
  if (doc.status === "extracting") return <span className="pill pill-info">{t("data.status.extracting")}</span>;
  if (doc.status === "error") return <span className="pill pill-danger">{t("data.status.error")}</span>;
  if (doc.status === "parsed" && Object.keys(doc.fields).length === 0) {
    return <span className="pill pill-muted">{t("data.status.notExtracted")}</span>;
  }
  if (warnCount > 0) return <span className="pill pill-warn">{t("data.status.needsReview", { n: warnCount })}</span>;
  return <span className="pill pill-info">{t("data.status.ready")}</span>;
}

function renderConfBadge(f: FieldResult, needsReview: boolean, t: ReturnType<typeof useI18n>["t"]) {
  if (f.not_found && !f.edited) return <span className="pill pill-muted">{t("data.field.notFound")}</span>;
  if (needsReview) {
    return <span className="pill pill-warn">{t("data.field.needsReviewPct", { pct: Math.round(f.confidence * 100) })}</span>;
  }
  if (f.edited) return <span className="pill pill-ok">{t("data.field.edited")}</span>;
  return <span className="pill pill-ok">{Math.round(f.confidence * 100)}%</span>;
}

interface FieldInputProps {
  className: string;
  type: FieldType;
  value: FieldResult["value"];
  placeholder: string;
  ariaLabel: string;
  onFocus: () => void;
  onClick: () => void;
  onCommit: (raw: string) => void;
}

/** 保留聚焦期间的输入草稿，避免 Number 尾点或 List 分隔符（`; `）被即时格式化吞掉。 */
function FieldInput({ className, type, value, placeholder, ariaLabel, onFocus, onClick, onCommit }: FieldInputProps) {
  const formatted = formatFieldValue(value);
  const [draft, setDraft] = useState(formatted);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(formatted);
  }, [formatted]);

  return (
    <input
      className={className}
      type="text"
      inputMode={type === "Number" ? "decimal" : undefined}
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onFocus={() => {
        focusedRef.current = true;
        onFocus();
      }}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        onCommit(next);
      }}
      onBlur={() => {
        focusedRef.current = false;
        setDraft(formatted);
      }}
    />
  );
}
