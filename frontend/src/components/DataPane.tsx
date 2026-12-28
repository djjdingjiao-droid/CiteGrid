import { hasResult, isProtected } from "../resultReducer";
import { Icon } from "./Icon";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  countNeedsReview,
  emptyFieldResult,
  formatBBox,
  formatCitationSummary,
  formatFieldValue,
  isFieldNeedsReview,
  isFieldStale,
} from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, FieldResult, FieldType, SchemaField } from "../types";
import type { ExtractProgress, FailedIncrementalBatch } from "../useDocuments";
import { EvidenceDetails, explain } from "./EvidenceDetails";
import { SummaryGrid, type ColumnExtractMode } from "./SummaryGrid";

export type DataViewMode = "form" | "grid";

export interface PendingSchemaSyncBanner {
  templateId: string;
  addedCount: number;
  changedCount: number;
  affectedDocCount: number;
  canSyncCurrentDoc: boolean;
  source?: "modal" | "inline";
  tunedFieldLabel?: string;
}

interface Props {
  onPick?: (key: string) => void;
  onUndo?: () => void;
  onApply?: () => void;
  docs: DocState[];
  activeDoc: DocState | null;
  schema: SchemaField[];
  rawSchema: SchemaField[];
  templateName: string;
  viewMode: DataViewMode;
  filterWarningsOnly: boolean;
  activeFieldKey: string | null;
  canExtract: boolean;
  extractProgress: ExtractProgress;
  extractingFieldKeys: string[];
  extractingFieldsByDoc: Record<string, string[]>;
  pendingSyncBanner: PendingSchemaSyncBanner | null;
  failedIncremental: FailedIncrementalBatch | null;
  onOpenSchema: () => void;
  onChangeView: (mode: DataViewMode) => void;
  onToggleFilterWarnings: () => void;
  onJumpNextWarning: () => void;
  onSelectField: (fieldKey: string, citationIndex?: number, original?: boolean) => void;
  onSelectDocCell: (docId: string, fieldKey?: string) => void;
  onUpdateField: (docId: string, fieldKey: string, rawText: string, type: FieldType) => void;
  onConfirmField: (docId: string, fieldKey: string) => void;
  onRestoreField: (docId: string, fieldKey: string) => void;
  onExtractDoc: (docId: string) => void;
  onExtractFields: (docId: string, fields: SchemaField[]) => void;
  onTuneFieldAndReextract: (docId: string, fieldKey: string, nextDesc: string, nextType: FieldType) => void;
  onExtractColumn: (fieldKey: string, mode: ColumnExtractMode) => void;
  onBatchSyncSchema: (scope: "all" | "current", overwriteEdited: boolean) => void;
  onDismissPendingSync: () => void;
  onRetryFailedIncremental: () => void;
  onDismissFailedIncremental: () => void;
  onCancelExtract: () => void;
  onRetryDoc: (docId: string) => void;
  onToggleVerified: () => void;
  onApproveAndNext: () => void;
  isGridExpanded: boolean;
  onToggleExpandGrid: () => void;
}

export function DataPane({
  onPick,
  onUndo,
  onApply,
  docs,
  activeDoc,
  schema,
  rawSchema,
  templateName,
  viewMode,
  filterWarningsOnly,
  activeFieldKey,
  canExtract,
  extractProgress,
  extractingFieldKeys,
  extractingFieldsByDoc,
  pendingSyncBanner,
  failedIncremental,
  onOpenSchema,
  onChangeView,
  onToggleFilterWarnings,
  onJumpNextWarning,
  onSelectField,
  onSelectDocCell,
  onUpdateField,
  onConfirmField,
  onRestoreField,
  onExtractDoc,
  onExtractFields,
  onTuneFieldAndReextract,
  onExtractColumn,
  onBatchSyncSchema,
  onDismissPendingSync,
  onRetryFailedIncremental,
  onDismissFailedIncremental,
  onCancelExtract,
  onRetryDoc,
  onToggleVerified,
  onApproveAndNext,
  isGridExpanded,
  onToggleExpandGrid,
}: Props) {
  const { t, err, lang } = useI18n();
  const citeCycleRef = useRef<Record<string, number>>({});
  const [overwriteEdited, setOverwriteEdited] = useState(false);
  const [tuningKey, setTuningKey] = useState<string | null>(null);
  const [tuneDesc, setTuneDesc] = useState("");
  const [tuneType, setTuneType] = useState<FieldType>("String");

  // 每次切换到不同模板或产生新一轮变更时重置覆盖开关为默认不勾选（校对保护）
  const syncResetKey = pendingSyncBanner
    ? `${pendingSyncBanner.templateId}:${pendingSyncBanner.source ?? "modal"}:${pendingSyncBanner.addedCount}:${pendingSyncBanner.changedCount}:${pendingSyncBanner.tunedFieldLabel ?? ""}`
    : "";
  useEffect(() => {
    setOverwriteEdited(false);
  }, [syncResetKey]);

  // 切换文档或视图时收起原地调说明面板
  useEffect(() => {
    setTuningKey(null);
  }, [activeDoc?.doc_id, viewMode]);

  useEffect(() => {
    if (tuningKey && !schema.some((col) => col.key === tuningKey)) {
      setTuningKey(null);
    }
  }, [schema, tuningKey]);

  const openTuneEditor = (col: SchemaField) => {
    if (tuningKey === col.key) {
      setTuningKey(null);
      return;
    }
    setTuningKey(col.key);
    setTuneDesc(col.desc);
    setTuneType(col.type);
    onSelectField(col.key);
  };

  const commitTuneEditor = (docId: string, fieldKey: string) => {
    const nextDesc = tuneDesc;
    const nextType = tuneType;
    setTuningKey(null);
    onTuneFieldAndReextract(docId, fieldKey, nextDesc, nextType);
  };

  const rawFieldByKey = useMemo(() => new Map(rawSchema.map((f) => [f.key, f])), [rawSchema]);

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

  const hasExtractedFields = activeDoc !== null && hasResult(activeDoc);
  const syncableFields =
    activeDoc && hasExtractedFields && canReextract && activeDoc.status !== "extracting"
      ? schema.filter((col) => {
          const existing = activeDoc.fields[col.key];
          if (!existing || existing.state === "pending") return true;
          return isFieldStale(existing, rawFieldByKey.get(col.key)) && !isProtected(existing);
        })
      : [];
  const hasStaleSyncable =
    activeDoc !== null &&
    syncableFields.some(
      (col) => col.key in activeDoc.fields && activeDoc.fields[col.key]?.state !== "pending",
    );
  const pendingSyncFields = syncableFields.filter((col) => !extractingFieldKeys.includes(col.key));
  const isExtractingSyncFields =
    syncableFields.length > 0 && syncableFields.some((col) => extractingFieldKeys.includes(col.key));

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
        <div className="view-tabs" role="group" aria-label={t("data.view.aria")}>
          <button
            aria-pressed={viewMode === "form"}
            className={viewMode === "form" ? "active" : ""}
            onClick={() => onChangeView("form")}
          >
            <Icon name="review" /> {t("data.view.form")}
          </button>
          <button
            aria-pressed={viewMode === "grid"}
            className={viewMode === "grid" ? "active" : ""}
            onClick={() => onChangeView("grid")}
          >
            <Icon name="table" /> {t("data.view.grid")}
          </button>
        </div>

        <div className="pane-header-actions">
          {onApply && (
            <button className="btn btn-sm" onClick={onApply}>
              {lang === "zh" ? "应用到其他文档" : "Apply to others"}
            </button>
          )}
          {onUndo && (
            <button className="btn btn-sm" onClick={onUndo}>
              {lang === "zh" ? "撤销" : "Undo"}
            </button>
          )}
          {activeDoc && renderDocStatusPill(activeDoc, warnCount, t)}
          {activeDoc?.status === "extracting" ? (
            <button className="btn btn-sm btn-cancel" onClick={onCancelExtract}>
              {t("side.extractCancel")}
            </button>
          ) : (
            canReextract &&
            (activeDoc.status !== "parsed" || hasExtractedFields || viewMode === "grid") && (
              <>
                {syncableFields.length > 0 && (
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={isExtractingSyncFields && pendingSyncFields.length === 0}
                    title={hasStaleSyncable ? t("data.extractUpdates.title") : t("data.extractMissing.title")}
                    onClick={() => onExtractFields(activeDoc.doc_id, pendingSyncFields)}
                  >
                    {isExtractingSyncFields && pendingSyncFields.length === 0 ? (
                      <>
                        <span className="spinner" aria-hidden /> {t("data.field.extracting")}
                      </>
                    ) : hasStaleSyncable ? (
                      t("data.extractUpdates", { n: syncableFields.length })
                    ) : (
                      t("data.extractMissing", { n: syncableFields.length })
                    )}
                  </button>
                )}
                <button
                  className="btn btn-sm reextract-trigger"
                  aria-label={t("data.reextract")}
                  title={
                    activeDoc.template_snapshot?.default_method === "fixed"
                      ? lang === "zh"
                        ? "按取值位置在本地重新提取"
                        : "Re-extract locally by position"
                      : t("data.reextract.title")
                  }
                  onClick={() => onExtractDoc(activeDoc.doc_id)}
                >
                  <Icon name="refresh" /> <span>{t("data.reextract")}</span>
                </button>
              </>
            )
          )}
        </div>
      </div>

      {extractProgress.active && (
        <div className="data-progress-strip" role="status" aria-live="polite">
          <div className="data-progress-main">
            <span className="extract-progress-text">
              <span className="spinner" aria-hidden />
              {t(
                extractProgress.mode === "incremental" ? "side.incrementalProgress" : "side.extractProgress",
                { done: extractProgress.done, total: extractProgress.total },
              )}
            </span>
            <div className="data-progress-track" aria-hidden>
              <div
                className="data-progress-fill"
                style={{
                  width: `${
                    extractProgress.total > 0
                      ? Math.round((extractProgress.done / extractProgress.total) * 100)
                      : 0
                  }%`,
                }}
              />
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-cancel" onClick={onCancelExtract}>
            {t("side.extractCancel")}
          </button>
        </div>
      )}

      {pendingSyncBanner && (
        <div className="sync-action-banner" role="region" aria-live="polite">
          <div className="sync-banner-top">
            <span className="sync-banner-icon" aria-hidden>
              <Icon name="refresh" />
            </span>
            <div className="sync-banner-text">
              {pendingSyncBanner.source === "inline"
                ? pendingSyncBanner.tunedFieldLabel &&
                  pendingSyncBanner.changedCount === 1 &&
                  pendingSyncBanner.addedCount === 0
                  ? t("sync.banner.titleInlineOne", {
                      label: pendingSyncBanner.tunedFieldLabel,
                      docs: pendingSyncBanner.affectedDocCount,
                    })
                  : t("sync.banner.titleInlineMany", {
                      changed: pendingSyncBanner.changedCount,
                      docs: pendingSyncBanner.affectedDocCount,
                    })
                : pendingSyncBanner.addedCount > 0 && pendingSyncBanner.changedCount > 0
                  ? t("sync.banner.titleBoth", {
                      added: pendingSyncBanner.addedCount,
                      changed: pendingSyncBanner.changedCount,
                      docs: pendingSyncBanner.affectedDocCount,
                    })
                  : pendingSyncBanner.addedCount > 0
                    ? t("sync.banner.titleAdded", {
                        added: pendingSyncBanner.addedCount,
                        docs: pendingSyncBanner.affectedDocCount,
                      })
                    : t("sync.banner.titleChanged", {
                        changed: pendingSyncBanner.changedCount,
                        docs: pendingSyncBanner.affectedDocCount,
                      })}
            </div>
          </div>
          <div className="sync-banner-controls">
            <label className="sync-banner-check">
              <input
                type="checkbox"
                checked={overwriteEdited}
                onChange={(e) => setOverwriteEdited(e.target.checked)}
              />
              <span>{t("sync.banner.overwriteEdited")}</span>
            </label>
            <div className="sync-banner-actions">
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => onBatchSyncSchema("all", overwriteEdited)}
              >
                {pendingSyncBanner.source === "inline"
                  ? t("sync.banner.syncOthersBtn", { n: pendingSyncBanner.affectedDocCount })
                  : t("sync.banner.batchBtn", { n: pendingSyncBanner.affectedDocCount })}
              </button>
              {pendingSyncBanner.source !== "inline" && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={!pendingSyncBanner.canSyncCurrentDoc}
                  onClick={() => onBatchSyncSchema("current", overwriteEdited)}
                >
                  {t("sync.banner.currentBtn")}
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={onDismissPendingSync}>
                {t("sync.banner.dismissBtn")}
              </button>
            </div>
          </div>
        </div>
      )}

      {!extractProgress.active && failedIncremental && failedIncremental.tasks.length > 0 && (
        <div className="sync-fail-banner" role="alert">
          <div className="sync-fail-text">
            <strong>
              {t("sync.fail.title", {
                fail: failedIncremental.tasks.length,
                ok: failedIncremental.okCount,
              })}
            </strong>{" "}
            <span>
              {failedIncremental.tasks
                .slice(0, 3)
                .map((item) => item.filename)
                .join("、")}
              {failedIncremental.tasks.length > 3 ? "…" : ""}
            </span>
          </div>
          <div className="sync-banner-actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={onRetryFailedIncremental}>
              {t("sync.fail.retryBtn", { n: failedIncremental.tasks.length })}
            </button>
            <button type="button" className="btn btn-sm" onClick={onDismissFailedIncremental}>
              {t("sync.fail.dismissBtn")}
            </button>
          </div>
        </div>
      )}

      {viewMode === "form" ? (
        <>
          {activeDoc?.status === "parsed" && !hasExtractedFields ? (
            <div className="sub-bar">
              <span>
                {t("data.empty.parsed", { pages: activeDoc.page_count, blocks: activeDoc.blocks.length })}
              </span>
              <button className="btn btn-sm btn-ghost" onClick={onJumpNextWarning}>
                <Icon name="next" /> {t("data.nextReview")}
              </button>
              <button
                className="btn btn-primary"
                disabled={!canExtract}
                onClick={() => onExtractDoc(activeDoc.doc_id)}
              >
                <Icon name="extract" /> {t("data.startExtract")}
              </button>
            </div>
          ) : (
            activeDoc && (
              <div className="sub-bar">
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <button
                    className={`btn btn-sm btn-toggle${filterWarningsOnly ? " active" : ""}`}
                    aria-pressed={filterWarningsOnly}
                    disabled={!activeDoc}
                    onClick={onToggleFilterWarnings}
                  >
                    <Icon name="filter" size={14} /> {t("data.filterReview", { n: warnCount })}
                  </button>
                  <button className="btn btn-sm" disabled={docs.length === 0} onClick={onJumpNextWarning}>
                    <Icon name="next" /> {t("data.nextReview")}
                  </button>
                </div>
                <span className="sub-bar-hint keyboard-hint">{t("data.shortcutHint")}</span>
              </div>
            )
          )}

          <div className="data-body">
            {schema.length === 0 ? (
              <div className="data-empty">{t("data.empty.noSchema")}</div>
            ) : !activeDoc || (!onPick && activeDoc.status === "parsed" && !hasExtractedFields) ? (
              <SchemaPreview schema={schema} templateName={templateName} onOpenSchema={onOpenSchema} />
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
            ) : (
              <>
                <div className={`tip-banner${warnCount > 0 ? " warn" : ""}`}>
                  <Icon name="info" />
                  <div>{warnCount > 0 ? t("data.banner.warn") : t("data.banner.tip")}</div>
                </div>

                {visibleFields.length === 0 ? (
                  <div className="data-empty">{t("data.empty.noReview")}</div>
                ) : (
                  <div className="field-list">
                    {visibleFields.map((col) => {
                      const isMissing =
                        !(col.key in activeDoc.fields) || activeDoc.fields[col.key]?.state === "pending";
                      const isFieldExtracting = extractingFieldKeys.includes(col.key);
                      const f = activeDoc.fields[col.key] ?? emptyFieldResult();
                      const isStale = !isMissing && isFieldStale(f, rawFieldByKey.get(col.key));
                      const isActive = activeFieldKey === col.key;
                      const needsReview = !isMissing && isFieldNeedsReview(f);
                      const cite = formatCitationSummary(f);
                      const displayVal = formatFieldValue(f.value);
                      const isEmpty = isMissing || f.not_found || displayVal === "";
                      const placeholder = isMissing
                        ? t("data.field.placeholderNotExtracted")
                        : isEmpty
                          ? t("data.field.placeholderEmpty")
                          : col.type === "List"
                            ? t("data.field.placeholderList")
                            : t("data.field.placeholder");
                      const reextractLabel = isMissing
                        ? t("data.field.extractOne")
                        : t("data.field.reextract");
                      const isTuning = tuningKey === col.key;

                      return (
                        <div
                          key={col.key}
                          className={`field-card${isActive ? " active" : ""}${needsReview ? " needs-review" : ""}${isStale ? " is-stale" : ""}${isMissing ? " not-extracted" : isEmpty ? " not-found" : ""}${isFieldExtracting ? " is-extracting" : ""}${isTuning ? " is-tuning" : ""}`}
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
                                !isMissing && <span className="cite-chip none">{t("data.cite.none")}</span>
                              )}
                              {isStale && !isFieldExtracting && (
                                <span className="pill pill-stale" title={t("data.field.staleTitle")}>
                                  {t("data.field.stale")}
                                </span>
                              )}
                              {renderConfBadge(f, needsReview, isMissing, isFieldExtracting, t)}
                              {canReextract && (
                                <>
                                  <button
                                    type="button"
                                    className={`field-tune-btn${isTuning ? " active" : ""}`}
                                    disabled={isFieldExtracting}
                                    aria-expanded={isTuning}
                                    aria-controls={`tune-panel-${col.key}`}
                                    title={t("data.field.tuneTitle")}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openTuneEditor(col);
                                    }}
                                  >
                                    <Icon name="edit" size={13} /> {t("data.field.tune")}
                                  </button>
                                  <button
                                    type="button"
                                    className="field-reextract-btn"
                                    disabled={isFieldExtracting}
                                    title={reextractLabel}
                                    aria-label={reextractLabel}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onExtractFields(activeDoc.doc_id, [col]);
                                    }}
                                  >
                                    {isFieldExtracting ? (
                                      <span className="spinner" aria-hidden />
                                    ) : (
                                      <Icon name="refresh" size={14} />
                                    )}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          <FieldInput
                            key={`${activeDoc.doc_id}:${col.key}`}
                            className={`field-input${isEmpty ? " is-empty" : ""}`}
                            type={col.type}
                            value={f.value}
                            placeholder={placeholder}
                            ariaLabel={col.label}
                            disabled={isFieldExtracting}
                            onFocus={() => onSelectField(col.key)}
                            onClick={() => onSelectField(col.key)}
                            onCommit={(raw) => onUpdateField(activeDoc.doc_id, col.key, raw, col.type)}
                          />

                          {isActive && (onPick || !!f.original_citations?.length) && (
                            <div className="source-actions">
                              {onPick && (
                                <button
                                  className="inline-action"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onPick(col.key);
                                  }}
                                >
                                  <Icon name="select" size={14} />
                                  {lang === "zh" ? "从原文取值" : "Fill from source"}
                                </button>
                              )}
                              {(f.edited || f.source_edited) && !!f.original_citations?.length && (
                                <button
                                  className="inline-action"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectField(col.key, 0, true);
                                  }}
                                >
                                  {lang === "zh" ? "原提取依据" : "Original source"} · P
                                  {f.original_citations[0].page}
                                </button>
                              )}
                              {f.issues?.includes("SOURCE_CHANGED") && (
                                <span>
                                  {lang === "zh"
                                    ? "原文已变化，请重新取值。"
                                    : "Source changed. Select again."}
                                </span>
                              )}
                            </div>
                          )}

                          {isActive && !isMissing && f.origin && (
                            <EvidenceDetails cell={f} onSource={(i) => onSelectField(col.key, i)} />
                          )}
                          {isTuning && (
                            <div
                              id={`tune-panel-${col.key}`}
                              className="field-tune-box"
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.stopPropagation();
                                  setTuningKey(null);
                                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  if (!isFieldExtracting) {
                                    commitTuneEditor(activeDoc.doc_id, col.key);
                                  }
                                }
                              }}
                            >
                              <div className="field-tune-row">
                                <label className="field-tune-label" htmlFor={`tune-type-${col.key}`}>
                                  {t("data.field.tuneTypeLabel")}
                                </label>
                                <select
                                  id={`tune-type-${col.key}`}
                                  className="modal-input field-tune-type-select"
                                  value={tuneType}
                                  onChange={(e) => setTuneType(e.target.value as FieldType)}
                                >
                                  <option value="String">String</option>
                                  <option value="Number">Number</option>
                                  <option value="Date">Date</option>
                                  <option value="List">List</option>
                                </select>
                              </div>
                              <div className="field-tune-desc-wrap">
                                <label className="field-tune-label" htmlFor={`tune-desc-${col.key}`}>
                                  {t("data.field.tuneDescLabel")}
                                </label>
                                <textarea
                                  id={`tune-desc-${col.key}`}
                                  className="modal-input field-tune-desc-input"
                                  rows={2}
                                  autoFocus
                                  value={tuneDesc}
                                  placeholder={t("data.field.tuneDescPlaceholder")}
                                  onChange={(e) => setTuneDesc(e.target.value)}
                                />
                              </div>
                              <div className="field-tune-actions">
                                <span className="field-tune-hint">{t("data.field.tuneHint")}</span>
                                <div className="field-tune-btns">
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => setTuningKey(null)}
                                  >
                                    {t("modal.cancel")}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-primary"
                                    disabled={isFieldExtracting}
                                    onClick={() => commitTuneEditor(activeDoc.doc_id, col.key)}
                                  >
                                    {t("data.field.tuneSaveBtn")}
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                          {(needsReview || f.edited || f.source_edited) && (
                            <div className="field-meta-row">
                              {needsReview ? (
                                <>
                                  <span className="field-warn-text">
                                    {f.warning ||
                                      f.issues?.map((code) => explain(code, lang === "zh")).join(" · ") ||
                                      t("data.field.needsReviewPct", { pct: Math.round(f.confidence * 100) })}
                                  </span>
                                  <button
                                    type="button"
                                    className="inline-action ok"
                                    disabled={
                                      isFieldExtracting ||
                                      (!!f.state &&
                                        ["blocked", "unreadable", "failed", "pending"].includes(f.state))
                                    }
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
                                    disabled={isFieldExtracting}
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

                          {needsReview && (f.edited || f.source_edited) && (
                            <div className="field-meta-row">
                              <span className="field-audit-text">
                                {t("data.field.aiOrig", {
                                  val: formatFieldValue(f.original_value) || t("data.field.emptyVal"),
                                })}
                              </span>
                              <button
                                type="button"
                                className="inline-action"
                                disabled={isFieldExtracting}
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
            <button
              type="button"
              className={`btn btn-sm btn-toggle${isGridExpanded ? " active" : ""}`}
              aria-pressed={isGridExpanded}
              onClick={onToggleExpandGrid}
            >
              {isGridExpanded ? t("grid.restore") : t("grid.expand")}
            </button>
          </div>
          <div className="data-body">
            <SummaryGrid
              docs={docs}
              activeDocId={activeDoc?.doc_id ?? null}
              activeFieldKey={activeFieldKey}
              schema={schema}
              rawSchema={rawSchema}
              templateName={templateName}
              canExtract={canExtract}
              extractingFields={extractingFieldsByDoc}
              onSelectCell={onSelectDocCell}
              onCommitEdit={onUpdateField}
              onExtractColumn={onExtractColumn}
            />
          </div>
        </>
      )}

      {activeDoc && (
        <div className="data-footer">
          <div
            className="cite-status"
            title={activeField?.citations.map((c) => formatBBox(c.bbox)).join(" · ")}
          >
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
              className="btn btn-primary"
              disabled={!activeDoc}
              title={t("data.verify.nextTitle")}
              onClick={onApproveAndNext}
            >
              <Icon name="check" /> {t("data.verify.next")} <kbd>⌘↵</kbd>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function SchemaPreview({
  schema,
  templateName,
  onOpenSchema,
}: Pick<Props, "schema" | "templateName" | "onOpenSchema">) {
  const { t } = useI18n();
  return (
    <div className="schema-preview">
      <div className="preview-heading">
        <h2>{t("data.preview", { name: templateName, n: schema.length })}</h2>
        <button className="btn btn-sm" onClick={onOpenSchema}>
          <Icon name="edit" size={14} /> {t("data.preview.edit")}
        </button>
      </div>
      <ol>
        {schema.map((field, index) => (
          <li key={field.key}>
            <span className="preview-index">{String(index + 1).padStart(2, "0")}</span>
            <div>
              <strong>{field.label}</strong>
              {field.desc && <p>{field.desc}</p>}
            </div>
            <span className="field-type">{field.type}</span>
          </li>
        ))}
      </ol>
      <p className="preview-hint">
        <Icon name="info" /> {t("data.preview.hint")}
      </p>
    </div>
  );
}

function renderDocStatusPill(doc: DocState, warnCount: number, t: ReturnType<typeof useI18n>["t"]) {
  if (doc.verified) return <span className="pill pill-ok">{t("data.status.verified")}</span>;
  if (doc.status === "parsing") return <span className="pill pill-info">{t("data.status.parsing")}</span>;
  if (doc.status === "extracting")
    return <span className="pill pill-info">{t("data.status.extracting")}</span>;
  if (doc.status === "error") return <span className="pill pill-danger">{t("data.status.error")}</span>;
  if (doc.status === "parsed" && !hasResult(doc)) {
    return <span className="pill pill-muted">{t("data.status.notExtracted")}</span>;
  }
  if (warnCount > 0)
    return <span className="pill pill-warn">{t("data.status.needsReview", { n: warnCount })}</span>;
  return <span className="pill pill-info">{t("data.status.ready")}</span>;
}

function renderConfBadge(
  f: FieldResult,
  needsReview: boolean,
  isMissing: boolean,
  isExtracting: boolean,
  t: ReturnType<typeof useI18n>["t"],
) {
  if (isExtracting) {
    return (
      <span className="pill pill-info">
        <span className="spinner" aria-hidden /> {t("data.field.extracting")}
      </span>
    );
  }
  if (isMissing) return <span className="pill pill-info">{t("data.field.notExtracted")}</span>;
  if (f.model_confidence === null && !f.not_found)
    return needsReview ? (
      <span className="pill pill-warn">{t("data.filterReview", { n: 1 })}</span>
    ) : f.edited ? (
      <span className="pill pill-ok">{t("data.field.edited")}</span>
    ) : null;
  if (f.not_found && !f.edited) return <span className="pill pill-muted">{t("data.field.notFound")}</span>;
  if (needsReview) {
    return (
      <span className="pill pill-warn">
        {t("data.field.needsReviewPct", { pct: Math.round(f.confidence * 100) })}
      </span>
    );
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
  disabled?: boolean;
  onFocus: () => void;
  onClick: () => void;
  onCommit: (raw: string) => void;
}

/** 保留聚焦期间的输入草稿，避免 Number 尾点或 List 分隔符（`; `）被即时格式化吞掉。 */
function FieldInput({
  className,
  type,
  value,
  placeholder,
  ariaLabel,
  disabled,
  onFocus,
  onClick,
  onCommit,
}: FieldInputProps) {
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
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onFocus={() => {
        focusedRef.current = true;
        onFocus();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          setDraft(formatted);
        }
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        focusedRef.current = false;
        if (draft !== formatted) onCommit(draft);
        setDraft(formatted);
      }}
    />
  );
}
