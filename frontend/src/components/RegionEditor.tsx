import { IS_DEMO_MODE } from "../config";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatFieldValue, projectSchema } from "../fieldUtils";
import { useI18n } from "../i18n";
import { cellAt } from "../resultReducer";
import { mid, pickText, type PickOptions, type SelectionDraft } from "../selection";
import type { Block, FieldType } from "../types";
import type { LabelRegion, ResultDoc } from "../typesV2";
import type { RecognitionJobs } from "../useRecognitionJobs";
import type { SelectionTool } from "../useSelection";
import { suggestLayout } from "../extraction";
import { operationMessage } from "../clientV2";
import { TableEditor, type PreviewProps } from "./TableEditor";
import { Icon } from "./Icon";

interface Props extends PreviewProps {
  doc: ResultDoc;
  tool: SelectionTool;
  jobs: RecognitionJobs;
  onDesign?: (p: SelectionDraft) => void;
  onCommit: (p: SelectionDraft, options: PickOptions) => void;
}

function nearLabels(blocks: Block[], p: SelectionDraft) {
  const [x, y, r, b] = p.box;
  return blocks
    .flatMap((item): LabelRegion["anchor"][] => {
      const a = item.bbox;
      if (
        item.page !== p.page ||
        item.alternative ||
        item.occluded?.length ||
        item.text.length > 40 ||
        !/[\p{Letter}]/u.test(item.text) ||
        /\d{3}/.test(item.text)
      )
        return [];
      const [l, t] = mid(a);
      if (a[2] <= x && x - a[2] < 0.2 && t >= y && t <= b)
        return [{ text: item.text, bbox: a, side: "right" }];
      if (a[3] <= y && y - a[3] < 0.09 && l >= x && l <= r)
        return [{ text: item.text, bbox: a, side: "below" }];
      return [];
    })
    .slice(-8);
}

function BlockList({ doc, tool }: { doc: ResultDoc; tool: SelectionTool }) {
  const zh = useI18n().lang === "zh";
  const state = tool.session!;
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(60);
  const selected = state.pick?.ids ?? [];
  const blocks = doc.blocks.filter(
    (b) => b.page === state.page && b.text.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <details className="block-list">
      <summary>
        {zh ? "按文字块选择" : "Select text blocks"} · {blocks.length}
        {selected.length > 0 ? " (" + selected.length + ")" : ""}
      </summary>
      <div className="block-filter">
        {doc.page_count > 1 && (
          <select
            className="select-control select-compact"
            value={state.page}
            aria-label={zh ? "原文页" : "Source page"}
            onChange={(e) => tool.choose(Number(e.target.value), [])}
          >
            {doc.pages.map((p) => (
              <option key={p.page} value={p.page}>
                {zh ? "第 " + p.page + " 页" : "Page " + p.page}
              </option>
            ))}
          </select>
        )}
        <input
          type="search"
          className="field-input"
          aria-label={zh ? "搜索原文" : "Search page"}
          placeholder={zh ? "搜索本页" : "Find on page"}
          value={search}
          onChange={(e) => {
            setLimit(60);
            setSearch(e.target.value);
          }}
        />
        {!!selected.length && (
          <button type="button" className="inline-action" onClick={() => tool.choose(state.page, [])}>
            {zh ? "清除" : "Clear"}
          </button>
        )}
      </div>
      <div className="block-items">
        {blocks.slice(0, limit).map((b) => (
          <label key={b.block_id}>
            <input
              type="checkbox"
              checked={selected.includes(b.block_id)}
              onChange={(e) =>
                tool.choose(
                  state.page,
                  e.target.checked ? [...selected, b.block_id] : selected.filter((id) => id !== b.block_id),
                )
              }
            />
            <span>
              {b.text}
              {b.alternative || b.occluded?.length ? (zh ? "（其他读数）" : " (alternate)") : ""}
            </span>
          </label>
        ))}
        {limit < blocks.length && (
          <button type="button" className="inline-action" onClick={() => setLimit((n) => n + 60)}>
            {zh ? "更多" : "Show more"}
          </button>
        )}
      </div>
    </details>
  );
}

export function RegionEditor({ doc, tool, jobs, onCommit, onDesign, ...previewProps }: Props) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const state = tool.session!,
    p = state.pick;
  const preview = useMemo(() => (p ? pickText(doc.blocks, p.page, p.box, p.ids) : null), [doc.blocks, p]);
  const [draft, setDraft] = useState<{ pick: SelectionDraft; text: string }>();
  // New pages can be published while the user is correcting this selection.
  const sameArea =
    p &&
    draft &&
    p.doc_id === draft.pick.doc_id &&
    p.page === draft.pick.page &&
    p.text_revision === draft.pick.text_revision &&
    p.box === draft.pick.box &&
    p.ids === draft.pick.ids;
  const text = sameArea ? draft.text : (preview?.text ?? "");
  const [key, setKey] = useState(state.target?.key ?? "");
  const [row, setRow] = useState(state.target?.row_id ?? doc.rows[0]?.row_id ?? "");
  const [detail, setDetail] = useState(doc.structure === "records" || !!state.target?.row_id);
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>("String");
  const [desc, setDesc] = useState("");
  const [required, setRequired] = useState(false);
  const [rule, setRule] = useState(!state.target);
  const [save, setSave] = useState(false),
    [name, setName] = useState("");
  const [anchor, setAnchor] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const layoutTask = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setLoading(false);
    return () => {
      layoutTask.current?.abort();
      layoutTask.current = null;
    };
  }, [p]);
  const body = useRef<HTMLDivElement>(null);
  const inTable = !!state.grid;
  useEffect(() => {
    if (!inTable) body.current?.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
  }, [inTable]);
  useEffect(() => {
    setAnchor("");
    setError("");
    setCopied(false);
  }, [p?.box, p?.ids, p?.page, p?.text_revision]);
  const t = doc.template_snapshot;
  const main = projectSchema(t?.schema ?? [], lang),
    columns = projectSchema(t?.row_schema ?? [], lang);
  const isRow = key ? columns.some((f) => f.key === key) : detail;
  const row_id = isRow ? row : null;
  const target = key ? { key, row_id } : null;
  const old = target ? cellAt(doc, target) : null;
  const anchors = useMemo(() => (p ? nearLabels(doc.blocks, p) : []), [p, doc.blocks]);
  const stale = !!p && (p.result_revision !== doc.result_revision || p.base_revision !== doc.base_revision);
  const busy = !!jobs.tasks[doc.doc_id] || loading;
  async function table() {
    if (!p || stale || busy || layoutTask.current) return;
    const controller = new AbortController();
    layoutTask.current = controller;
    setError("");
    setLoading(true);
    try {
      const grid = await suggestLayout(doc, p, lang, controller.signal);
      if (!controller.signal.aborted) tool.setGrid(grid);
    } catch (e) {
      if (!controller.signal.aborted) setError(operationMessage(e, zh));
    } finally {
      if (controller === layoutTask.current) {
        layoutTask.current = null;
        setLoading(false);
      }
    }
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setError(
        zh ? "未能复制，请选中文本后使用复制快捷键。" : "Select the text and copy it with the keyboard.",
      );
    }
  };
  const submit = () => {
    if (!p || stale || (isRow && !row)) return;
    const base = {
      text,
      addMain: doc.structure === "records" && !isRow,
      saveRule: rule && !isRow,
      saveAs: save ? name.trim() : undefined,
      anchor: anchor ? anchors[Number(anchor) - 1] : undefined,
    };
    try {
      if (target) onCommit(p, { ...base, target });
      else
        onCommit(p, { ...base, field: { label: label.trim(), type, desc: desc.trim(), required }, row_id });
    } catch (e) {
      setError(
        e instanceof Error && e.message === "INVALID_NUMBER"
          ? zh
            ? "请只保留一个数字，或选择文本类型。"
            : "Enter one number or use Text."
          : zh
            ? "目标或原文已变化，请重新选择。"
            : "Source or destination changed. Select again.",
      );
    }
  };
  if (state.grid && p) return <TableEditor {...previewProps} doc={doc} tool={tool} />;
  const preferTable = !target && (preview?.lines.length ?? 0) >= 2;
  return (
    <aside className="data-pane region-editor" aria-label={zh ? "框选原文" : "Select source"}>
      <div className="pane-header">
        <strong>{zh ? "框选原文" : "Select source"}</strong>
        <div className="record-actions">
          <button className="btn btn-sm" aria-pressed={!!state.browsing} onClick={tool.toggleBrowse}>
            {state.browsing ? (zh ? "继续框选" : "Resume selection") : zh ? "浏览原文" : "Pan"}
          </button>
          <button className="btn btn-sm" onClick={tool.close}>
            {zh ? "取消" : "Cancel"} <kbd>Esc</kbd>
          </button>
        </div>
      </div>
      <div className="region-body" ref={body}>
        <div className="region-source">
          <Icon name="file" size={15} />
          <span className="filename">{doc.filename}</span>
          <span>{zh ? "第 " + state.page + " 页" : "Page " + state.page}</span>
        </div>
        {!p && (
          <div className="region-intro">
            <h2>{zh ? "在原文上拖出一个框" : "Drag a box on the page"}</h2>
            <p>
              {zh
                ? "松手后可以调整边界，或从下方文字块中选择。"
                : "Release to adjust the edges, or choose text blocks below."}
            </p>
            {IS_DEMO_MODE && (
              <button className="btn btn-sm" onClick={() => tool.draw(1, [0, 0, 1, 1])}>
                {zh ? "选中整张示例" : "Select the whole sample"}
              </button>
            )}
            {target && (
              <p>
                {zh ? "将填入 " : "Destination "}
                {isRow ? "#" + doc.rows.find((r) => r.row_id === row)?.order + " · " : ""}
                {[...main, ...columns].find((f) => f.key === key)?.label}
              </p>
            )}
          </div>
        )}
        <BlockList doc={doc} tool={tool} />
        {p && preview && (
          <>
            {(IS_DEMO_MODE || previewProps.session.caps?.features.tables) && (
              <div className={"table-suggestion" + (preferTable ? " recommended" : "")}>
                <button
                  type="button"
                  className={"btn btn-sm" + (preferTable ? " btn-primary" : "")}
                  disabled={busy || !!doc.active_job_id || stale}
                  onClick={() => void table()}
                >
                  <Icon name="table" size={15} />
                  {loading
                    ? zh
                      ? "检查列线中…"
                      : "Detecting columns…"
                    : zh
                      ? "提取为表格"
                      : "Extract as table"}
                </button>
                {onDesign && !!preview.text && (
                  <button
                    type="button"
                    className="inline-action"
                    disabled={busy || !!doc.active_job_id || stale}
                    onClick={() => onDesign(p)}
                  >
                    {zh ? "按选区智能建表…" : "Suggest fields from selection…"}
                  </button>
                )}
                {preferTable && (
                  <span>
                    {zh ? "多行文字，可检查表头与列线" : "Check headers and dividers for these lines"}
                  </span>
                )}
              </div>
            )}
            <div className="region-preview">
              <div className="region-line">
                <label htmlFor="region-text">{zh ? "选区文字" : "Selected text"}</label>
                <div className="record-actions">
                  <button
                    type="button"
                    className="inline-action"
                    disabled={!text}
                    onClick={() => void copy()}
                  >
                    {copied ? (zh ? "已复制" : "Copied") : zh ? "复制" : "Copy"}
                  </button>
                  {jobs.external && (
                    <button
                      type="button"
                      className="inline-action"
                      disabled={busy || !!doc.active_job_id || stale}
                      onClick={() => jobs.showRemote(doc, [p.page], tool.view.angles[p.page] ?? 0, p.box)}
                    >
                      {zh ? "外部识别…" : "External OCR…"}
                    </button>
                  )}
                  {jobs.enabled && (
                    <button
                      type="button"
                      className="inline-action"
                      disabled={busy || !!doc.active_job_id || stale}
                      onClick={() =>
                        void jobs.start(doc, [p.page], "force", tool.view.angles[p.page] ?? 0, p.box)
                      }
                    >
                      <Icon name="refresh" size={13} />
                      {zh ? "重读选区" : "Read area again"}
                    </button>
                  )}
                </div>
              </div>
              <textarea
                className="field-input"
                id="region-text"
                value={text}
                spellCheck={false}
                rows={Math.min(6, Math.max(2, preview.lines.length))}
                onChange={(e) => {
                  setDraft({ pick: p, text: e.target.value });
                  setCopied(false);
                  setError("");
                }}
                placeholder={
                  zh ? "可手动填写，保留选区位置" : "Type a value to keep this area as a manual reference"
                }
              />
              {stale ? (
                <p className="region-warning" role="alert">
                  {zh ? "原文或结果已变化，请重新框选。" : "Source or result changed. Select again."}
                </p>
              ) : preview.partial || !preview.text ? (
                <p className="region-warning" role="status">
                  {zh
                    ? "部分文字无法准确拆分。请调整边界、重读选区或手动填写。"
                    : "Some text cannot be split safely. Adjust the box, read it again, or type the value."}
                </p>
              ) : text !== preview.text ? (
                <p>
                  {zh
                    ? "手改值将保留选区位置，待人工复核。"
                    : "Edited values keep a link to the area for review."}
                </p>
              ) : null}
            </div>
            <div className="region-form">
              {(main.length > 0 || columns.length > 0) && (
                <div className="region-pair">
                  <label>
                    {zh ? "填入位置" : "Destination"}
                    <select
                      className="select-control"
                      value={key}
                      onChange={(e) => {
                        setKey(e.target.value);
                        setRule(!e.target.value);
                        setSave(false);
                        setError("");
                      }}
                    >
                      <option value="">{zh ? "新建字段" : "New field"}</option>
                      {main.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                      {columns.map((f) => (
                        <option key={f.key} value={f.key}>
                          {zh ? "明细 · " : "Row · "}
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!key && doc.structure !== "single" && (
                    <label>
                      {zh ? "所属层级" : "Level"}
                      <select
                        className="select-control"
                        value={detail ? "row" : "doc"}
                        onChange={(e) => setDetail(e.target.value === "row")}
                      >
                        <option value="doc">
                          {doc.structure === "records"
                            ? zh
                              ? "新增基本信息"
                              : "Add main fields"
                            : zh
                              ? "基本信息"
                              : "Main"}
                        </option>
                        <option value="row">{zh ? "明细列" : "Detail"}</option>
                      </select>
                    </label>
                  )}
                  {isRow && (
                    <label>
                      {zh ? "记录行" : "Row"}
                      <select className="select-control" value={row} onChange={(e) => setRow(e.target.value)}>
                        {!doc.rows.length && (
                          <option value="">{zh ? "需先添加行" : "Add a row first"}</option>
                        )}
                        {doc.rows.map((r) => (
                          <option key={r.row_id} value={r.row_id}>
                            #{r.order} ·{" "}
                            {formatFieldValue(r.fields[columns[0].key]?.value ?? null).slice(0, 32)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              {!key && !detail && doc.structure === "records" && (
                <p>
                  {zh
                    ? "将复制当前模板，保留已有明细并新增基本信息。"
                    : "Create a new rule with main fields and keep all existing rows."}
                </p>
              )}
              {!key ? (
                <>
                  <div className="region-pair">
                    <label>
                      {zh ? "字段名" : "Field name"}
                      <input
                        className="field-input"
                        value={label}
                        maxLength={120}
                        placeholder={zh ? "例如订单号" : "e.g. Order ID"}
                        onChange={(e) => setLabel(e.target.value)}
                      />
                    </label>
                    <label>
                      {zh ? "类型" : "Type"}
                      <select
                        className="select-control"
                        value={type}
                        onChange={(e) => setType(e.target.value as FieldType)}
                      >
                        {(["String", "Number", "Date", "List"] as const).map((v, i) => (
                          <option key={v} value={v}>
                            {(zh ? ["文本", "数字", "日期", "列表"] : ["Text", "Number", "Date", "List"])[i]}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <details>
                    <summary>{zh ? "字段说明与必填设置" : "Description and requirement"}</summary>
                    <label>
                      {zh ? "字段说明" : "Description"}
                      <input className="field-input" value={desc} onChange={(e) => setDesc(e.target.value)} />
                    </label>
                    <label className="region-check">
                      <input
                        type="checkbox"
                        checked={required}
                        onChange={(e) => setRequired(e.target.checked)}
                      />
                      {zh ? "必填" : "Required"}
                    </label>
                  </details>
                </>
              ) : (
                <p className="old-value">
                  {zh ? "原值" : "Previous value"} <b>{formatFieldValue(old?.value ?? null) || "—"}</b>
                </p>
              )}
              {!isRow && (
                <label className="region-check">
                  <input type="checkbox" checked={rule} onChange={(e) => setRule(e.target.checked)} />
                  {zh ? "记住取值位置，用于同版式文档" : "Remember this area for matching documents"}
                </label>
              )}
              {!isRow && rule && anchors.length > 0 && (
                <label>
                  {zh ? "定位方式" : "Locate by"}
                  <select
                    className="select-control"
                    value={anchor}
                    onChange={(e) => setAnchor(e.target.value)}
                  >
                    <option value="">{zh ? "固定位置" : "Fixed position"}</option>
                    {anchors.map((a, i) => (
                      <option key={i} value={i + 1}>
                        {a.text} · {a.side === "right" ? (zh ? "右侧" : "right") : zh ? "下方" : "below"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {(!key || (rule && !isRow)) && (
                <label className="region-check">
                  <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
                  {zh ? "另存为新模板" : "Save as new template"}
                </label>
              )}
              {save && (
                <label>
                  {zh ? "模板名称" : "Template name"}
                  <input
                    className="field-input"
                    value={name}
                    maxLength={120}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="region-warning">
            {error}
          </p>
        )}
      </div>
      {p && (
        <div className="data-footer">
          <button className="btn btn-sm" onClick={() => tool.choose(state.page, [])}>
            {zh ? "重新框选" : "Redraw"}
          </button>
          <button
            className="btn btn-primary"
            onClick={submit}
            disabled={
              stale ||
              busy ||
              !text.trim() ||
              (!key && !label.trim()) ||
              (isRow && !row) ||
              (save && !name.trim())
            }
          >
            {key ? (zh ? "填入字段" : "Fill field") : zh ? "新建并填入" : "Create and fill"}
          </button>
        </div>
      )}
    </aside>
  );
}
