import { IS_DEMO_MODE } from "../config";
import type { FocusRequest } from "./PdfPane";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatFieldValue, parseFieldInput, projectSchema } from "../fieldUtils";
import { pendingTargets } from "../incremental";
import { enCount, useI18n } from "../i18n";
import {
  cellAt,
  confirmed,
  hasResult,
  isExcluded,
  isProtected,
  reviewCount,
  type transition,
} from "../resultReducer";
import type { SchemaField } from "../types";
import type { Cell, ResultDoc, Row, Target } from "../typesV2";
import type { ExtractTarget } from "../extraction";
import { EvidenceDetails, explain } from "./EvidenceDetails";
import { ReviewIssues } from "./ReviewIssues";
import { ModalDialog } from "./ModalDialog";
import { Icon } from "./Icon";

export type Change = (id: string, action: Parameters<typeof transition>[1]) => boolean;
type Selection = Target & { doc_id: string };
interface Props {
  doc: ResultDoc;
  docs: ResultDoc[];
  change: Change;
  focus: FocusRequest | null;
  preview?: boolean;
  onRedraw?: () => void;
  onReview?: () => void;
  onExtract?: (targets?: ExtractTarget[]) => void;
  onApply?: () => void;
  onTune?: (target: ExtractTarget, description: string) => void;
  onSync?: (keys: string[]) => void;
  onPick?: (target: Target) => void;
  onSelect: (id: string, key: string, row_id: string | null, index?: number, original?: boolean) => void;
  onUndo: (id: string) => void;
  onVerify: () => void;
  onNext: () => void;
  onExport: () => void;
}
const PAGE_SIZE = 50;

function Editor({
  field,
  cell,
  onEdit,
  onFocus,
  label,
}: {
  field: SchemaField;
  cell: Cell;
  onEdit: (v: Cell["value"]) => boolean;
  onFocus: () => void;
  label: string;
}) {
  const formatted = formatFieldValue(cell.value);
  const [draft, setDraft] = useState<string>();
  // Long text can scroll. Leave common identifiers, dates and timestamps visible at a glance.
  const length = Math.min(32, formatted.slice(0, 32).replace(/[^\x00-\xff]/g, "00").length);
  return (
    <input
      type="text"
      title={formatted}
      size={Math.max(5, length)}
      style={{ "--content-width": length + "ch" } as React.CSSProperties}
      value={draft ?? formatted}
      aria-label={label}
      inputMode={field.type === "Number" ? "decimal" : undefined}
      placeholder={cell.state === "blocked" ? "!" : cell.state === "pending" ? "…" : ""}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={onFocus}
      onClick={onFocus}
      onBlur={() => {
        if (draft != null && draft !== formatted) onEdit(parseFieldInput(draft, field.type));
        setDraft(undefined);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.preventDefault();
          setDraft(undefined);
        }
        if (e.key === "Enter") {
          if (!e.ctrlKey && !e.metaKey) e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const cell = e.currentTarget.closest("td"),
            row = cell?.parentElement;
          if (!row || !cell) return;
          const next = e.key === "ArrowDown" ? row.nextElementSibling : row.previousElementSibling;
          next?.children[cell.cellIndex]?.querySelector("input")?.focus();
        }
      }}
    />
  );
}

export function RecordTable({
  doc,
  docs,
  change,
  onPick,
  focus,
  onSelect,
  onUndo,
  onVerify,
  onNext,
  onExport,
  preview = false,
  onRedraw,
  onReview,
  onApply,
  onExtract,
  onTune,
  onSync,
}: Props) {
  const { lang, t } = useI18n(),
    zh = lang === "zh";
  const [tune, setTune] = useState<{ target: ExtractTarget; field: SchemaField; description: string }>();
  const [split, setSplit] = useState<{ row_id: string; keys: string[] }>();
  const [showFiltered, setShowFiltered] = useState(false);
  const [summary, setSummary] = useState(false);
  const [main, setMain] = useState(false);
  const [filter, setFilter] = useState(false);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const pageSize = preview && !expanded ? 3 : PAGE_SIZE;
  const [selected, setSelected] = useState<Selection | null>(null);
  const [citation, setCitation] = useState(0);
  const template = doc.template_snapshot!;
  const master = doc.structure === "master_detail";
  const summaryMain = master && summary && main;
  const mainFields = projectSchema(template.schema, lang);
  const columns = summaryMain ? mainFields : projectSchema(template.row_schema, lang);
  const filtering = filter && !showFiltered;
  const items = useMemo(() => {
    const items: { doc: ResultDoc; row: Row | null }[] = [];
    for (const d of summary ? docs : [doc]) {
      if (summaryMain) {
        if (
          !filtering ||
          Object.values(d.fields).some((f) => f.needs_review) ||
          d.issues.some((i) => !i.row_id && !i.resolution)
        )
          items.push({ doc: d, row: null });
      } else
        for (const r of d.rows) {
          if (
            !filtering ||
            Object.entries(r.fields).some(([k, f]) => f.needs_review && !isExcluded(d, r.row_id, k)) ||
            d.issues.some((i) => i.row_id === r.row_id && !i.resolution)
          )
            items.push({ doc: d, row: r });
        }
    }
    return items;
  }, [doc, docs, summary, summaryMain, filtering]);
  const maxPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const current = Math.min(page, maxPage);
  const shown = items.slice(current * pageSize, (current + 1) * pageSize);
  const active = selected && selected.doc_id === doc.doc_id ? cellAt(doc, selected) : null;
  const issue =
    selected &&
    doc.issues.find((i) => !i.resolution && i.key === selected.key && (i.row_id ?? null) === selected.row_id);
  const reviewed = summary ? docs.reduce((a, b) => a + reviewCount(b), 0) : reviewCount(doc);
  const blocked = active && ["blocked", "unreadable", "failed", "pending"].includes(active.state);
  const definition =
    selected && (selected.row_id ? template.row_schema : template.schema).find((f) => f.key === selected.key);
  const pending = useMemo(
    () =>
      onSync || onExtract
        ? docs.map((d) => ({ id: d.doc_id, targets: pendingTargets(d) })).filter((x) => x.targets.length)
        : [],
    [docs, !!onSync, !!onExtract],
  );
  const local = pending.find((item) => item.id === doc.doc_id)?.targets;
  const scopeKeys = [...new Set(pending.flatMap((x) => x.targets.map((t) => t.key)))];
  useEffect(() => {
    setPage(0);
  }, [summary, filter, summaryMain, doc.template_id]);
  const pane = useRef<HTMLElement>(null);
  const scrolled = useRef(0);
  useEffect(() => {
    if (!focus || focus.docId !== doc.doc_id || focus.token === scrolled.current || !cellAt(doc, focus))
      return;
    const target = { doc_id: focus.docId, key: focus.key, row_id: focus.row_id };
    setSelected(target);
    setCitation(focus.citationIndex);
    if (!focus.fromBbox && pane.current?.contains(document.activeElement)) {
      scrolled.current = focus.token;
      return;
    }
    const pos = items.findIndex((i) => i.doc.doc_id === doc.doc_id && i.row?.row_id === focus.row_id);
    if (focus.row_id && pos < 0) {
      setMain(false);
      if (filter) setShowFiltered(true);
      return;
    }
    if (!focus.row_id && summary && !main) {
      setMain(true);
      if (filter) setShowFiltered(true);
      return;
    }
    const index = focus.row_id ? pos : summary ? items.findIndex((i) => i.doc.doc_id === doc.doc_id) : 0;
    if (index < 0) {
      if (filter) setShowFiltered(true);
      return;
    }
    if (Math.floor(index / pageSize) !== current) {
      setPage(Math.floor(index / pageSize));
      return;
    }
    const token = requestAnimationFrame(() => {
      const el = pane.current?.querySelector<HTMLElement>(
        '.record-cell[data-doc="' +
          CSS.escape(doc.doc_id) +
          '"][data-row="' +
          CSS.escape(focus.row_id ?? "") +
          '"][data-field="' +
          CSS.escape(focus.key) +
          '"]',
      );
      if (el) {
        scrolled.current = focus.token;
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    });
    return () => cancelAnimationFrame(token);
  }, [focus, doc, items, current, summary, main]);
  function render(d: ResultDoc, r: Row | null, f: SchemaField) {
    const target = { doc_id: d.doc_id, row_id: r?.row_id ?? null, key: f.key };
    const cell = cellAt(d, target);
    if (!cell) return <span>—</span>;
    const isActive =
      selected?.doc_id === target.doc_id && selected.row_id === target.row_id && selected.key === f.key;
    const excluded = isExcluded(d, target.row_id, f.key);
    const blocked =
      cell.state === "blocked" ||
      d.issues.some(
        (i) =>
          i.severity === "block" && !i.resolution && i.key === f.key && (i.row_id ?? null) === target.row_id,
      );
    const label = d.filename + " " + (r ? r.order + " " : "") + f.label;
    return (
      <div
        data-doc={d.doc_id}
        data-row={r?.row_id ?? ""}
        data-field={f.key}
        className={
          "record-cell" +
          (isActive ? " selected" : "") +
          (excluded ? " excluded" : blocked || cell.needs_review ? " review" : "")
        }
      >
        <Editor
          field={f}
          cell={cell}
          label={label}
          onFocus={() => {
            setSelected(target);
            setCitation(0);
            onSelect(target.doc_id, target.key, target.row_id);
          }}
          onEdit={(value) => change(d.doc_id, { ...target, type: "edit", value })}
        />
        {excluded ? (
          <span className="cell-flag" title={zh ? "已排除" : "Excluded"}>
            ×
          </span>
        ) : (
          (blocked || cell.needs_review || isProtected(cell)) && (
            <span className="cell-flag" title={cell.issues.join(", ")}>
              {blocked ? "!" : cell.needs_review ? "?" : confirmed(cell) ? "✓" : "•"}
            </span>
          )
        )}
      </div>
    );
  }
  return (
    <section
      ref={pane}
      className={"data-pane records-pane" + (preview ? " preview-table" : "")}
      aria-label={t("data.aria")}
    >
      <div className="pane-header">
        {preview ? (
          <strong>
            {zh
              ? "预览 " + shown.length + " 行，共 " + items.length + " 行"
              : "Preview " + shown.length + " of " + enCount(items.length, "row")}
          </strong>
        ) : (
          <div className="view-tabs">
            <button
              className={!summary ? "active" : ""}
              aria-pressed={!summary}
              onClick={() => setSummary(false)}
            >
              {t("data.view.form")}
            </button>
            <button
              className={summary ? "active" : ""}
              aria-pressed={summary}
              onClick={() => setSummary(true)}
            >
              {t("data.view.grid")}
            </button>
          </div>
        )}
        <div className="record-actions">
          {preview && items.length > 3 && (
            <button
              className="inline-action"
              onClick={() => {
                setExpanded(!expanded);
                setPage(0);
              }}
            >
              {expanded ? (zh ? "收起" : "Show three") : zh ? "查看全部" : "View all"}
            </button>
          )}
          {onApply && (
            <button className="btn btn-sm" onClick={onApply}>
              {zh ? "应用到其他文档" : "Apply to others"}
            </button>
          )}
          {doc.undoEntry && (
            <button className="btn btn-sm" onClick={() => onUndo(doc.doc_id)}>
              {zh ? "撤销" : "Undo"}
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={() => {
              setFilter(!filter);
              setShowFiltered(false);
            }}
            aria-pressed={filtering}
          >
            <Icon name="filter" size={13} />
            {zh ? "待复核" : "Review"} {reviewed}
          </button>
          {onReview && reviewed > 0 && (
            <button className="inline-action" onClick={onReview}>
              {zh ? "下一项" : "Next issue"}
            </button>
          )}
        </div>
      </div>
      <div className="sub-bar">
        {master && summary ? (
          <select
            className="select-control select-compact"
            value={main ? "main" : "rows"}
            aria-label={zh ? "汇总层级" : "Summary level"}
            onChange={(e) => setMain(e.target.value === "main")}
          >
            <option value="main">{zh ? "基本信息" : "Main"}</option>
            <option value="rows">{zh ? "明细" : "Details"}</option>
          </select>
        ) : (
          <strong>
            {master ? (zh ? "基本信息和明细" : "Main and details") : zh ? "每条一行" : "Records"}
          </strong>
        )}
        <span>
          {zh ? items.length + " 行" : enCount(items.length, "row")}
          {doc.coverage.count_status === "unknown" &&
            hasResult(doc) &&
            (zh ? " · 行数待核实" : " · count uncertain")}
        </span>
        {filter && showFiltered && (
          <button className="inline-action" onClick={() => setShowFiltered(false)}>
            {zh ? "恢复待复核筛选" : "Restore filter"}
          </button>
        )}
        {!summary && onExtract && (
          <button
            className={"btn btn-sm" + (hasResult(doc) ? "" : " btn-primary")}
            onClick={() => onExtract()}
          >
            <Icon name="refresh" size={13} />
            {hasResult(doc) ? (zh ? "重新提取" : "Re-extract") : zh ? "开始提取" : "Extract"}
          </button>
        )}
        {onSync && (pending.length > 1 || (pending.length && !local)) ? (
          <button className="inline-action" onClick={() => onSync(scopeKeys)}>
            {zh ? "同步待补提项 · " + pending.length + " 份" : "Sync pending · " + pending.length + " docs"}
          </button>
        ) : (
          local &&
          onExtract && (
            <button className="inline-action" onClick={() => onExtract(local)}>
              {zh ? "补提 " + local.length + " 格" : "Fill " + enCount(local.length, "cell")}
            </button>
          )
        )}
        {!summary && (
          <button className="btn btn-sm" onClick={() => change(doc.doc_id, { type: "add" })}>
            <Icon name="add" size={13} />
            {zh ? "添加行" : "Add row"}
          </button>
        )}
      </div>
      {!summary && master && (
        <div className="master-grid">
          {mainFields.map((f) => (
            <label key={f.key}>
              {f.label}
              {render(doc, null, f)}
            </label>
          ))}
        </div>
      )}
      {!summary && (
        <ReviewIssues
          doc={doc}
          change={change}
          select={(target) => onSelect(doc.doc_id, target.key, target.row_id)}
        />
      )}
      <div className="record-scroll">
        <table className="record-table">
          <thead>
            <tr>
              <th>{summary ? (zh ? "来源" : "Source") : "# "}</th>
              {columns.map((f) => (
                <th key={f.key}>
                  {f.label}
                  {f.required ? " *" : ""}
                  {onExtract && !summary && !!doc.rows.length && (
                    <button
                      className="column-refresh"
                      type="button"
                      aria-label={f.label + (zh ? "整列补提" : " re-extract column")}
                      title={zh ? "整列补提" : "Re-extract column"}
                      onClick={() => onExtract([{ key: f.key, scope: "row", row_id: null }])}
                    >
                      <Icon name="refresh" size={12} />
                    </button>
                  )}
                </th>
              ))}
              {!summary && <th aria-label={zh ? "行操作" : "Row actions"} />}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ doc: d, row: r }) => (
              <tr key={JSON.stringify([d.doc_id, r?.row_id])}>
                <th scope="row" title={d.filename + " · " + (r?.row_id ?? d.doc_id)}>
                  {summary ? d.filename + " " : ""}
                  {r?.order}
                </th>
                {columns.map((f) => (
                  <td key={f.key}>{render(d, r, f)}</td>
                ))}
                {!summary && r && (
                  <td className="row-controls">
                    <button
                      disabled={r.order <= 1}
                      aria-label={zh ? "上移第 " + r.order + " 行" : "Move row " + r.order + " up"}
                      onClick={() => change(d.doc_id, { type: "move", row_id: r.row_id, to: r.order - 2 })}
                    >
                      ↑
                    </button>
                    <button
                      disabled={r.order >= d.rows.length}
                      aria-label={zh ? "下移第 " + r.order + " 行" : "Move row " + r.order + " down"}
                      onClick={() => change(d.doc_id, { type: "move", row_id: r.row_id, to: r.order })}
                    >
                      ↓
                    </button>
                    <button
                      aria-label={zh ? "删除第 " + r.order + " 行" : "Delete row " + r.order}
                      onClick={() => {
                        const n = Object.values(r.fields).filter(isProtected).length;
                        if (
                          !n ||
                          window.confirm(
                            zh
                              ? "将删除含 " + n + " 个手改或已确认值的记录，继续？"
                              : "Delete row with " + n + " protected cells?",
                          )
                        )
                          change(d.doc_id, { type: "remove", row_id: r.row_id });
                      }}
                    >
                      ×
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && (
          <p className="record-empty">
            {filtering
              ? zh
                ? "没有待复核的行"
                : "No rows to review"
              : doc.run_state === "failed"
                ? zh
                  ? "提取失败，原结果已保留"
                  : "Extraction failed. Existing results kept."
                : !hasResult(doc)
                  ? zh
                    ? "尚未提取，可手动添加行"
                    : "Not extracted. Add a row manually."
                  : doc.run_state === "complete"
                    ? zh
                      ? "未检测到记录"
                      : "No records detected"
                    : zh
                      ? "未完成，行数待核实"
                      : "Incomplete. Check the row count."}
            {!summary && !filtering && onRedraw && (
              <button className="inline-action" onClick={onRedraw}>
                {zh ? "重新框选" : "Select area"}
              </button>
            )}
          </p>
        )}
      </div>
      {maxPage > 0 && (!preview || expanded) && (
        <div className="record-actions pagination">
          <button className="btn btn-sm" disabled={!current} onClick={() => setPage(current - 1)}>
            ‹
          </button>
          {current + 1} / {maxPage + 1}
          <button className="btn btn-sm" disabled={current === maxPage} onClick={() => setPage(current + 1)}>
            ›
          </button>
        </div>
      )}
      {active && selected && (
        <div className="record-inspector">
          {(active.needs_review || issue) && (
            <span className="cell-problem">
              {issue
                ? explain(issue.code, zh)
                : active.issues.map((c) => explain(c, zh)).join(zh ? "。" : ". ") || active.warning}
            </span>
          )}
          {onExtract && (
            <button
              className="inline-action"
              onClick={() =>
                onExtract([
                  { key: selected.key, row_id: selected.row_id, scope: selected.row_id ? "row" : "document" },
                ])
              }
            >
              {zh ? "重提此格" : "Re-extract cell"}
            </button>
          )}
          {onTune && definition && (
            <button
              className="inline-action"
              onClick={() => {
                const field = projectSchema([definition], lang)[0];
                setTune({
                  target: {
                    key: selected.key,
                    row_id: selected.row_id,
                    scope: selected.row_id ? "row" : "document",
                  },
                  field,
                  description: field.desc,
                });
              }}
            >
              {zh ? "调整说明" : "Edit instructions"}
            </button>
          )}
          {onPick && (
            <button className="inline-action" onClick={() => onPick(selected)}>
              <Icon name="select" size={13} />
              {zh ? "从原文取值" : "Fill from source"}
            </button>
          )}
          {(active.edited || active.source_edited) && !!active.original_citations.length && (
            <button
              className="inline-action"
              onClick={() => onSelect(doc.doc_id, selected.key, selected.row_id, 0, true)}
            >
              {zh ? "原提取依据" : "Original source"}
            </button>
          )}
          {active.citations.length > 0 && (
            <button
              className="inline-action"
              onClick={() => {
                const next = (citation + 1) % active.citations.length;
                setCitation(next);
                onSelect(doc.doc_id, selected.key, selected.row_id, next);
              }}
            >
              P{active.citations[citation]?.page} · {zh ? "查看出处" : "Source"} {citation + 1}/
              {active.citations.length}
            </button>
          )}
          {(active.needs_review || issue) && !blocked && (
            <button
              className="btn btn-sm"
              onClick={() => change(doc.doc_id, { type: "confirm", ...selected })}
            >
              {active.value == null
                ? zh
                  ? "确认缺失"
                  : "Confirm missing"
                : zh
                  ? "确认此格"
                  : "Confirm cell"}
            </button>
          )}
          {(active.edited || active.source_edited) && (
            <button
              className="btn btn-sm"
              onClick={() => change(doc.doc_id, { type: "restore", ...selected })}
            >
              {zh ? "还原" : "Restore"} {formatFieldValue(active.original_value)}
            </button>
          )}
          {selected.row_id && (
            <>
              {template.row_schema.length > 1 && (
                <button
                  className="inline-action"
                  onClick={() => setSplit({ row_id: selected.row_id!, keys: [selected.key] })}
                >
                  {zh ? "拆行" : "Split row"}
                </button>
              )}
              {doc.rows[0]?.row_id !== selected.row_id && (
                <button
                  className="inline-action"
                  onClick={() => {
                    if (
                      window.confirm(
                        zh
                          ? "将此行并入上一行，同列文字接续。已有数字冲突时停止。"
                          : "Join this row to the previous one? Text is appended. Numeric conflicts stop the merge.",
                      )
                    )
                      change(doc.doc_id, { type: "join", row_id: selected.row_id!, appendText: true });
                  }}
                >
                  {zh ? "并入上一行" : "Join previous"}
                </button>
              )}
            </>
          )}
          <EvidenceDetails
            cell={active}
            onSource={(i) => {
              setCitation(i);
              onSelect(doc.doc_id, selected.key, selected.row_id, i);
            }}
          />
        </div>
      )}
      {tune && onTune && (
        <ModalDialog
          open
          width="460px"
          title={(zh ? "调整说明 · " : "Edit instructions · ") + tune.field.label}
          onClose={() => setTune(undefined)}
          footer={
            <div className="modal-foot-actions">
              <button className="btn" onClick={() => setTune(undefined)}>
                {zh ? "取消" : "Cancel"}
              </button>
              <button
                className="btn btn-primary"
                disabled={tune.description.trim() === tune.field.desc.trim()}
                onClick={() => {
                  onTune(tune.target, tune.description.trim());
                  setTune(undefined);
                }}
              >
                {zh ? "保存并准备重提此格" : "Save and review cell"}
              </button>
            </div>
          }
        >
          <div className="region-form">
            <label>
              {zh ? "提取说明" : "Extraction instructions"}
              <textarea
                className="text-input"
                rows={4}
                autoFocus
                value={tune.description}
                onChange={(e) => setTune({ ...tune, description: e.target.value })}
              />
            </label>
            <p>
              {zh
                ? "说明会更新到使用此模板的 " +
                  docs.length +
                  " 份文档，现有值保留。下一步只预览当前格，其他待补提项可稍后同步。"
                : "Updates this template for " +
                  enCount(docs.length, "document") +
                  " and keeps existing values. Preview this cell next and sync the remaining changes later."}
            </p>
          </div>
        </ModalDialog>
      )}
      {split && (
        <ModalDialog
          open
          title={zh ? "移入新行的列" : "Columns to move into a new row"}
          onClose={() => setSplit(undefined)}
          footer={
            <div className="modal-foot-actions">
              <button className="btn" onClick={() => setSplit(undefined)}>
                {zh ? "取消" : "Cancel"}
              </button>
              <button
                className="btn btn-primary"
                disabled={!split.keys.length || split.keys.length === template.row_schema.length}
                onClick={() => {
                  if (change(doc.doc_id, { ...split, type: "split" })) setSplit(undefined);
                }}
              >
                {zh ? "拆行" : "Split row"}
              </button>
            </div>
          }
        >
          <div className="region-form">
            {projectSchema(template.row_schema, lang).map((f) => (
              <label key={f.key} className="region-check">
                <input
                  type="checkbox"
                  checked={split.keys.includes(f.key)}
                  onChange={(e) =>
                    setSplit({
                      ...split,
                      keys: e.target.checked ? [...split.keys, f.key] : split.keys.filter((k) => k !== f.key),
                    })
                  }
                />
                {f.label} ·{" "}
                {formatFieldValue(cellAt(doc, { row_id: split.row_id, key: f.key })?.value ?? null) || "—"}
              </label>
            ))}
          </div>
        </ModalDialog>
      )}
      {!preview && (
        <div className="data-footer">
          <button className="inline-action" onClick={onExport} disabled={!hasResult(doc)}>
            {IS_DEMO_MODE ? (zh ? "导出结果" : "Export") : zh ? "导出 Excel" : "Export Excel"}
          </button>
          <div className="record-actions">
            <button className="btn btn-sm" onClick={onVerify}>
              {doc.verified ? t("data.verify.unmark") : t("data.verify.mark")}
            </button>
            <button className="btn btn-primary" onClick={onNext}>
              {t("data.verify.next")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
