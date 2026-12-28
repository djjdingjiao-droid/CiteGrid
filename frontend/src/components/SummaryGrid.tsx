import { hasResult, isProtected } from "../resultReducer";
import { Icon } from "./Icon";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatFieldValue, isFieldNeedsReview, isFieldStale } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, FieldType, SchemaField } from "../types";

export type ColumnExtractMode = "missing_or_stale" | "skip_edited" | "force";

interface Props {
  docs: DocState[];
  activeDocId: string | null;
  activeFieldKey: string | null;
  schema: SchemaField[];
  rawSchema: SchemaField[];
  templateName: string;
  canExtract: boolean;
  extractingFields: Record<string, string[]>;
  onSelectCell: (docId: string, fieldKey?: string) => void;
  onCommitEdit: (docId: string, fieldKey: string, rawText: string, type: FieldType) => void;
  onExtractColumn: (fieldKey: string, mode: ColumnExtractMode) => void;
}

interface EditingCell {
  docId: string;
  fieldKey: string;
}

export function SummaryGrid({
  docs,
  activeDocId,
  activeFieldKey,
  schema,
  rawSchema,
  templateName,
  canExtract,
  extractingFields,
  onSelectCell,
  onCommitEdit,
  onExtractColumn,
}: Props) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurRef = useRef(false);

  const rawFieldByKey = useMemo(
    () => new Map(rawSchema.map((f) => [f.key, f])),
    [rawSchema],
  );

  const extractableDocs = useMemo(
    () =>
      docs.filter(
        (d) =>
          d.pages.length > 0 &&
          !d.doc_id.startsWith("local_") &&
          d.status !== "parsing" &&
          d.status !== "extracting",
      ),
    [docs],
  );

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  if (docs.length === 0) {
    return <div className="data-empty">{t("grid.empty")}</div>;
  }

  const startEdit = (doc: DocState, field: SchemaField) => {
    const f = doc.fields[field.key];
    skipBlurRef.current = false;
    setDraft(formatFieldValue(f?.value ?? null));
    setEditing({ docId: doc.doc_id, fieldKey: field.key });
    onSelectCell(doc.doc_id, field.key);
  };

  const cancelEdit = () => {
    skipBlurRef.current = true;
    setEditing(null);
  };

  const commitEdit = (docId: string, field: SchemaField) => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    setEditing(null);
    onCommitEdit(docId, field.key, draft, field.type);
  };

  return (
    <div className="grid-wrap" tabIndex={0} role="region" aria-label={t("grid.aria")}>
      <table className="data-grid">
        <caption>{t("grid.caption", { name: templateName })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("grid.colDoc")}</th>
            <th scope="col" style={{ textAlign: "center" }}>
              {t("grid.colStatus")}
            </th>
            {schema.map((col) => {
              const rawCol = rawFieldByKey.get(col.key) ?? col;
              const missingOrStaleCount = extractableDocs.filter((d) => {
                const existing = d.fields[col.key];
                if (!existing || existing.state==="pending") return true;
                return isFieldStale(existing, rawCol) && !isProtected(existing);
              }).length;
              const skipEditedCount = extractableDocs.filter(
                (d) => !isProtected(d.fields[col.key]),
              ).length;
              const totalExtractableCount = extractableDocs.length;
              const isColExtracting = docs.some((d) =>
                (extractingFields[d.doc_id] ?? []).includes(col.key),
              );

              return (
                <th key={col.key} scope="col">
                  <div className="grid-th-inner">
                    <span className="grid-th-label" title={col.desc || col.label}>
                      {col.label}
                    </span>
                    {missingOrStaleCount > 0 && (
                      <span
                        className="grid-th-badge"
                        title={t("grid.colMenu.pendingBadgeTitle", { n: missingOrStaleCount })}
                      >
                        {missingOrStaleCount}
                      </span>
                    )}
                    {canExtract && (
                      <ColumnActionMenu
                        col={col}
                        missingOrStaleCount={missingOrStaleCount}
                        skipEditedCount={skipEditedCount}
                        totalExtractableCount={totalExtractableCount}
                        isColExtracting={isColExtracting}
                        onAction={(mode) => onExtractColumn(col.key, mode)}
                      />
                    )}
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => {
            const isRowActive = d.doc_id === activeDocId;
            const hasWarn = Object.values(d.fields).some((f) => isFieldNeedsReview(f));
            const docHasAnyFields = hasResult(d);
            const docExtractingKeys = extractingFields[d.doc_id] ?? [];
            return (
              <tr key={d.doc_id} className={isRowActive ? "active-row" : ""}>
                <th scope="row" onClick={() => onSelectCell(d.doc_id)}>
                  <div className="filename" title={d.filename}>
                    <span>{d.filename}</span>
                  </div>
                </th>
                <td style={{ textAlign: "center" }} onClick={() => onSelectCell(d.doc_id)}>
                  {renderStatusBadge(d, hasWarn, t("grid.statusPending"))}
                </td>
                {schema.map((col) => {
                  const f = d.fields[col.key];
                  const rawCol = rawFieldByKey.get(col.key) ?? col;
                  const isAct = d.doc_id === activeDocId && col.key === activeFieldKey;
                  const isCellExtracting = docExtractingKeys.includes(col.key);
                  const isEditing =
                    !isCellExtracting &&
                    editing?.docId === d.doc_id &&
                    editing.fieldKey === col.key;
                  const isMissing = (!f || f.state==="pending") && docHasAnyFields;
                  const isStale = Boolean(f) && isFieldStale(f, rawCol);
                  const warn = isFieldNeedsReview(f);
                  const textVal = formatFieldValue(f?.value ?? null);
                  const isEmpty = !f || f.not_found || textVal === "";

                  if (isCellExtracting) {
                    return (
                      <td
                        key={col.key}
                        className={`extracting-cell${isAct ? " active-cell" : ""}`}
                        data-doc={d.doc_id}
                        data-key={col.key}
                        onClick={() => onSelectCell(d.doc_id, col.key)}
                      >
                        <span className="grid-cell-extracting">
                          <span className="spinner" aria-hidden />
                          <span>{t("data.field.extracting")}</span>
                        </span>
                      </td>
                    );
                  }

                  if (isEditing) {
                    return (
                      <td
                        key={col.key}
                        className="active-cell"
                        data-doc={d.doc_id}
                        data-key={col.key}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          ref={inputRef}
                          className="grid-inline-input"
                          type="text"
                          value={draft}
                          aria-label={col.label}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              commitEdit(d.doc_id, col);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEdit();
                            }
                          }}
                          onBlur={() => commitEdit(d.doc_id, col)}
                        />
                      </td>
                    );
                  }

                  const cls = [
                    isAct ? "active-cell" : "",
                    warn ? "warn-cell" : "",
                    isStale && !f?.edited ? "stale-cell" : "",
                    isMissing ? "missing-cell" : isEmpty ? "empty-cell" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");

                  const display = isMissing
                    ? t("grid.cellNotExtracted")
                    : isEmpty
                      ? t("grid.cellNotFound")
                      : `${warn ? "⚠ " : ""}${f?.edited ? "✎ " : ""}${isStale && !f?.edited ? "↻ " : ""}${textVal}`;

                  const valLabel = isMissing
                    ? t("data.field.notExtracted")
                    : isEmpty
                      ? t("data.field.notFound")
                      : textVal;

                  return (
                    <td
                      key={col.key}
                      className={cls}
                      data-doc={d.doc_id}
                      data-key={col.key}
                      title={
                        isStale
                          ? t("grid.cellStaleTitle", { val: valLabel })
                          : t("grid.cellTitle", { val: valLabel })
                      }
                      onClick={() => onSelectCell(d.doc_id, col.key)}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === "F2") {
                          e.preventDefault();
                          startEdit(d, col);
                        } else if (e.key === " ") {
                          e.preventDefault();
                          onSelectCell(d.doc_id, col.key);
                        }
                      }}
                      onDoubleClick={() => startEdit(d, col)}
                    >
                      {display}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface ColumnActionMenuProps {
  col: SchemaField;
  missingOrStaleCount: number;
  skipEditedCount: number;
  totalExtractableCount: number;
  isColExtracting: boolean;
  onAction: (mode: ColumnExtractMode) => void;
}

const SUPPORTS_FOCUSGROUP =
  typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;

function supportsAnchorPositionArea(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function"
    ? CSS.supports("position-area: block-end")
    : false;
}

function ColumnActionMenu({
  col,
  missingOrStaleCount,
  skipEditedCount,
  totalExtractableCount,
  isColExtracting,
  onAction,
}: ColumnActionMenuProps) {
  const { t } = useI18n();
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const triggerId = `col-menu-trigger-${safeId}`;
  const menuId = `col-menu-pop-${safeId}`;
  const anchorName = `--col-menu-${safeId}`;

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const enterOnOpenRef = useRef(false);
  const [open, setOpen] = useState(false);

  // 非原生 focusgroup 浏览器降级补全 ARIA menu 角色
  useEffect(() => {
    const group = groupRef.current;
    if (!group || SUPPORTS_FOCUSGROUP) return;
    group.setAttribute("role", "menu");
    group.querySelectorAll("button").forEach((btn) => {
      if (!btn.hasAttribute("role")) btn.setAttribute("role", "menuitem");
    });
  }, []);

  // 同步 Popover toggle 状态与不支持 Anchor Positioning 浏览器的定位降级
  useEffect(() => {
    const pop = popoverRef.current;
    if (!pop) return;

    const positionFallback = () => {
      const trigger = triggerRef.current;
      if (!trigger || supportsAnchorPositionArea()) return;
      const tr = trigger.getBoundingClientRect();
      const pr = pop.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 8;
      let left = tr.right - pr.width;
      if (left < margin) left = Math.max(margin, Math.min(tr.left, vw - pr.width - margin));
      let top = tr.bottom + 4;
      if (top + pr.height > vh - margin && tr.top - pr.height - 4 >= margin) {
        top = tr.top - pr.height - 4;
      }
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
    };

    const onToggle = (ev: Event) => {
      const nextOpen = (ev as ToggleEvent).newState === "open";
      setOpen(nextOpen);
      if (nextOpen) {
        positionFallback();
        if (enterOnOpenRef.current) {
          enterOnOpenRef.current = false;
          const firstEnabled = groupRef.current?.querySelector<HTMLButtonElement>(
            "button:not(:disabled)",
          );
          firstEnabled?.focus({ preventScroll: true });
        }
      }
    };

    pop.addEventListener("toggle", onToggle);
    return () => pop.removeEventListener("toggle", onToggle);
  }, []);

  // 仅当不支持原生 Anchor Positioning 时，滚动即关闭菜单避免漂移
  useEffect(() => {
    if (!open || supportsAnchorPositionArea()) return;
    const closeOnScroll = () => {
      const pop = popoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
      try {
        if (pop?.matches(":popover-open")) pop.hidePopover?.();
      } catch {
        // ignore
      }
    };
    window.addEventListener("scroll", closeOnScroll, true);
    return () => window.removeEventListener("scroll", closeOnScroll, true);
  }, [open]);

  const hideMenu = () => {
    const pop = popoverRef.current as (HTMLDivElement & { hidePopover?: () => void }) | null;
    try {
      if (pop?.matches(":popover-open")) pop.hidePopover?.();
    } catch {
      // ignore
    }
  };

  const openAndFocusFirst = () => {
    const pop = popoverRef.current as (HTMLDivElement & { showPopover?: () => void }) | null;
    if (!pop) return;
    if (pop.matches(":popover-open")) {
      const firstEnabled = groupRef.current?.querySelector<HTMLButtonElement>(
        "button:not(:disabled)",
      );
      firstEnabled?.focus({ preventScroll: true });
      return;
    }
    enterOnOpenRef.current = true;
    triggerRef.current?.click();
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Tab") {
      hideMenu();
      return;
    }
    if (SUPPORTS_FOCUSGROUP) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
    );
    if (items.length === 0) return;
    const cur = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : cur < 0
            ? 0
            : (cur + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    e.preventDefault();
    items[next].focus({ preventScroll: true });
  };

  const runAction = (mode: ColumnExtractMode) => {
    hideMenu();
    onAction(mode);
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={`grid-col-menu-btn${open ? " is-open" : ""}${missingOrStaleCount > 0 ? " has-pending" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("grid.colMenu.triggerAria", { label: col.label })}
        title={t("grid.colMenu.triggerTitle", { label: col.label })}
        popoverTarget={menuId}
        style={{ anchorName } as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            openAndFocusFirst();
          }
        }}
      >
        {isColExtracting ? <span className="spinner" aria-hidden /> : <Icon name="refresh" size={14} />}
      </button>
      <div
        ref={popoverRef}
        id={menuId}
        className="grid-col-popover"
        {...({ popover: "auto" } as Record<string, string>)}
        style={{ positionAnchor: anchorName } as React.CSSProperties}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          ref={groupRef}
          className="grid-col-menu-list"
          {...({ focusgroup: "menu nomemory" } as Record<string, string>)}
          aria-labelledby={triggerId}
          onKeyDown={handleMenuKeyDown}
        >
          <button
            type="button"
            className={`grid-col-menu-item${missingOrStaleCount > 0 ? " highlight" : ""}`}
            disabled={missingOrStaleCount === 0}
            onClick={() => runAction("missing_or_stale")}
          >
            <span className="grid-col-menu-icon" aria-hidden>
              <Icon name="extract" size={14} />
            </span>
            <span>{t("grid.colMenu.missingOrStale", { n: missingOrStaleCount })}</span>
          </button>
          <button
            type="button"
            className="grid-col-menu-item"
            disabled={skipEditedCount === 0}
            onClick={() => runAction("skip_edited")}
          >
            <span className="grid-col-menu-icon" aria-hidden>
              <Icon name="refresh" size={14} />
            </span>
            <span>{t("grid.colMenu.skipEdited")}</span>
          </button>
          <hr aria-hidden="true" className="grid-col-menu-sep" />
          <button
            type="button"
            className="grid-col-menu-item danger"
            disabled={totalExtractableCount === 0}
            onClick={() => runAction("force")}
          >
            <span className="grid-col-menu-icon" aria-hidden>
              <Icon name="refresh" size={14} />
            </span>
            <span>{t("grid.colMenu.forceAll")}</span>
          </button>
        </div>
      </div>
    </>
  );
}

function renderStatusBadge(d: DocState, hasWarn: boolean, pendingText: string) {
  if (d.status === "parsing" || d.status === "extracting") {
    return (
      <span className="pill pill-info">
        <span className="spinner" aria-hidden />
      </span>
    );
  }
  if (d.status === "error") return <span className="pill pill-danger"><Icon name="close" /></span>;
  if (d.verified) return <span className="pill pill-ok">✓</span>;
  if (hasWarn) return <span className="pill pill-warn">⚠</span>;
  return <span className="pill pill-info">{pendingText}</span>;
}
