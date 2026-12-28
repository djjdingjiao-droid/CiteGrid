import { enCount } from "../i18n";
import { useState } from "react";
import { insertColumn, moveLine, removeLine, type Grid, type GridColumn } from "../tableDraft";
import type { FieldType } from "../types";
import type { Template } from "../typesV2";
import { Icon } from "./Icon";

interface Props {
  grid: Grid;
  change: (value: Grid) => void;
  reset: (header?: number) => void;
  carry: Template | null;
  preserve: boolean;
  onCarry: (enabled: boolean) => void;
}

function EdgeInput({ grid: g, i, change }: Pick<Props, "grid" | "change"> & { i: number }) {
  const [draft, setDraft] = useState<string>();
  return (
    <input
      className="field-input"
      type="number"
      step="1"
      min={Math.ceil(g.columns[i].left * g.width) + 2}
      max={Math.floor(g.columns[i + 1].right * g.width) - 2}
      value={draft ?? Math.round(g.columns[i].right * g.width)}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setDraft(undefined);
        }
      }}
      onBlur={() => {
        if (draft) change(moveLine(g, i, Number(draft) / g.width));
        setDraft(undefined);
      }}
    />
  );
}

export function TableSettings({ grid: g, change, reset, carry, preserve, onCarry }: Props) {
  const zh = g.lang === "zh";
  const selected = g.columns.filter((c) => c.include);
  const [settings, setSettings] = useState("");
  const apply = (v: Partial<Grid>) => change({ ...g, ...v });
  const update = (i: number, patch: Partial<GridColumn>) => {
    const columns = g.columns.map((c, j) => (i === j ? { ...c, ...patch } : c));
    const included = (k: string) => columns.some((c) => c.include && c.key === k);
    const first = columns.find((c) => c.include)?.key ?? "";
    apply({
      columns,
      rowKey: included(g.rowKey) ? g.rowKey : "",
      rowStart: included(g.rowStart) ? g.rowStart : first,
      stopKey: included(g.stopKey) ? g.stopKey : first,
    });
  };
  const lineOptions = (start = 0) =>
    g.bands.map((line, i) =>
      i >= start ? (
        <option key={i} value={i}>
          {i + 1} · {line.text.slice(0, 60)}
        </option>
      ) : null,
    );
  const choices = selected.map((c) => (
    <option key={c.key} value={c.key}>
      {c.label}
    </option>
  ));
  return (
    <div className="region-form grid-settings">
      <div className="region-line">
        <strong>
          {preserve ? (zh ? "基本信息和明细" : "Main and details") : zh ? "每条一行" : "Records"}
        </strong>
        <span>
          {zh ? selected.length + " 列" : enCount(selected.length, "column")} ·{" "}
          {zh ? "预计 " + g.estimated + " 行" : "~" + enCount(g.estimated, "row")}
        </span>
      </div>
      <p>
        {g.reason === "limited_evidence"
          ? zh
            ? "重复行较少，请确认是否适合建表。单个值可返回填入字段。"
            : "Few repeated rows. Check the structure, or go back to fill a single field."
          : g.reason === "fields_and_rows"
            ? zh
              ? "检测到表格和表外信息。可保留或后续添加基本信息。"
              : "Found rows and fields outside the table. Keep or add main fields."
            : zh
              ? "根据多行中重复出现的列位置建议。拖动原文上的蓝线调整分列。"
              : "Repeated column positions found. Drag the blue dividers on the page to adjust."}
      </p>
      {carry && (
        <label className="region-check">
          <input type="checkbox" checked={preserve} onChange={(e) => onCarry(e.target.checked)} />
          {zh
            ? "保留当前 " + carry.schema.length + " 个基本字段，新增明细"
            : "Keep " + carry.schema.length + " main fields and add details"}
        </label>
      )}
      <div className="region-pair">
        <label>
          {zh ? "表头位置" : "Header row"}
          <select
            className="select-control"
            value={g.headerIndex}
            onChange={(e) => reset(Number(e.target.value))}
          >
            <option value={-1}>{zh ? "无表头" : "No header"}</option>
            {lineOptions()}
          </select>
        </label>
        {g.headerIndex === -1 && (
          <label>
            {zh ? "数据起始行" : "First row"}
            <select
              className="select-control"
              value={g.startIndex}
              onChange={(e) => apply({ startIndex: Number(e.target.value) })}
            >
              {lineOptions()}
            </select>
          </label>
        )}
      </div>
      <div className="region-line">
        <strong>{zh ? "保留列与类型" : "Columns and types"}</strong>
        <button className="inline-action" onClick={() => reset(g.headerIndex)}>
          {zh ? "恢复建议" : "Reset"}
        </button>
      </div>
      {g.needsConfirmation && (
        <p className="region-warning">
          {zh
            ? "部分列边界不确定。请在原图上检查蓝线和表头文字。"
            : "Check the dividers and header labels against the image."}
        </p>
      )}
      <div className="grid-columns">
        {g.columns.map((col, i) => (
          <div key={col.key} className="grid-column">
            <div className="grid-definition">
              <label className="region-check">
                <input
                  type="checkbox"
                  aria-label={(zh ? "保留列 " : "Include column ") + (i + 1)}
                  checked={col.include}
                  onChange={(e) => update(i, { include: e.target.checked })}
                />
                {i + 1}
              </label>
              <input
                className="field-input"
                maxLength={120}
                aria-label={(zh ? "列名 " : "Column name ") + (i + 1)}
                value={col.label}
                onChange={(e) => update(i, { label: e.target.value })}
              />
              <select
                className="select-control"
                aria-label={col.label + (zh ? "类型" : " type")}
                value={col.type}
                onChange={(e) => update(i, { type: e.target.value as FieldType })}
              >
                {(["String", "Number", "Date", "List"] as const).map((val, i) => (
                  <option key={val} value={val}>
                    {(zh ? ["文本", "数字", "日期", "列表"] : ["Text", "Number", "Date", "List"])[i]}
                  </option>
                ))}
              </select>
              <button
                className="btn btn-icon btn-sm"
                aria-label={col.label + (zh ? "列设置" : " column options")}
                aria-expanded={settings === col.key}
                title={zh ? "列设置" : "Column options"}
                onClick={() => setSettings(settings === col.key ? "" : col.key)}
              >
                <Icon name="schema" size={14} />
              </button>
            </div>
            {settings === col.key && (
              <div className="grid-options">
                <div className="region-pair">
                  {g.headerIndex >= 0 && (
                    <label>
                      {zh ? "原文表头" : "Header text"}
                      <input
                        className="field-input"
                        value={col.title}
                        onChange={(e) => update(i, { title: e.target.value })}
                      />
                    </label>
                  )}
                  {i < g.columns.length - 1 && (
                    <label>
                      {zh ? "右侧列线位置" : "Right divider"}
                      <EdgeInput grid={g} i={i} change={change} />
                    </label>
                  )}
                </div>
                <label>
                  {zh ? "提取说明" : "Description"}
                  <input
                    className="field-input"
                    value={col.desc}
                    onChange={(e) => update(i, { desc: e.target.value })}
                  />
                </label>
                <div className="record-actions">
                  <label className="region-check">
                    <input
                      type="checkbox"
                      checked={col.required}
                      onChange={(e) => update(i, { required: e.target.checked })}
                    />
                    {zh ? "必填" : "Required"}
                  </label>
                  {col.type === "String" && (
                    <label className="region-check">
                      <input
                        type="checkbox"
                        checked={col.wrap}
                        onChange={(e) => update(i, { wrap: e.target.checked })}
                      />
                      {zh ? "允许续行" : "Allow wrapped lines"}
                    </label>
                  )}
                </div>
                <div className="record-actions">
                  <button className="btn btn-sm" onClick={() => change(insertColumn(g, i))}>
                    {zh ? "从中间拆列" : "Split column"}
                  </button>
                  {i + 1 < g.columns.length && (
                    <button className="btn btn-sm" onClick={() => change(removeLine(g, i))}>
                      {zh ? "与右列合并" : "Merge right"}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <details>
        <summary>{zh ? "行识别与结束条件" : "Row detection and stopping rules"}</summary>
        <div className="region-pair">
          <label>
            {zh ? "新记录起始列" : "Row starts at"}
            <select
              className="select-control"
              value={g.rowStart}
              onChange={(e) => apply({ rowStart: e.target.value })}
            >
              {choices}
            </select>
          </label>
          <label>
            {zh ? "唯一标识列" : "Unique row key"}
            <select
              className="select-control"
              value={g.rowKey}
              onChange={(e) => apply({ rowKey: e.target.value })}
            >
              <option value="">{zh ? "按原文位置匹配" : "Use source location"}</option>
              {choices}
            </select>
          </label>
        </div>
        <div className="region-pair">
          <label>
            {zh ? "结束标签所在列" : "Stop column"}
            <select
              className="select-control"
              value={g.stopKey}
              onChange={(e) => apply({ stopKey: e.target.value })}
            >
              {choices}
            </select>
          </label>
          <label>
            {zh ? "结束标签，用逗号分隔" : "Stop labels, comma-separated"}
            <input
              className="field-input"
              value={g.stopLabels}
              onChange={(e) => apply({ stopLabels: e.target.value })}
            />
          </label>
        </div>
        <label>
          {zh ? "末行" : "Last row"}
          <select
            className="select-control"
            value={g.endIndex ?? ""}
            onChange={(e) => apply({ endIndex: e.target.value === "" ? null : Number(e.target.value) })}
          >
            <option value="">{zh ? "跟随内容自动延伸" : "Extend to the end of the data"}</option>
            {lineOptions(g.startIndex)}
          </select>
        </label>
        <label>
          {zh ? "应用页面" : "Pages"}
          <select
            className="select-control"
            value={g.pageRule}
            onChange={(e) => apply({ pageRule: e.target.value as Grid["pageRule"] })}
          >
            <option value="each">{zh ? "每一页" : "Each page"}</option>
            <option value="number">{zh ? "仅第 " + g.page + " 页" : "Page " + g.page + " only"}</option>
            <option value="first">{zh ? "首页" : "First page"}</option>
            <option value="last">{zh ? "末页" : "Last page"}</option>
          </select>
        </label>
        {g.pageRule === "each" && g.headerIndex >= 0 && (
          <label className="region-check">
            <input
              type="checkbox"
              checked={g.continuous}
              onChange={(e) => apply({ continuous: e.target.checked })}
            />
            {zh ? "允许无重复表头的连续页" : "Allow continuation pages without a header"}
          </label>
        )}
      </details>
    </div>
  );
}
