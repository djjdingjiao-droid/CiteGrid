import { useI18n } from "../i18n";
import type { SchemaField, TemplatePreset } from "../types";
import type { Region, Structure, Template } from "../typesV2";

export type RuleSettings = Pick<Template, "row_key" | "checks" | "regions" | "default_method">;
export function settingsFor(t: TemplatePreset, structure: Structure): RuleSettings {
  if ((t.structure ?? "single") !== structure)
    return { row_key: [], checks: [], regions: [], default_method: "smart" };
  return {
    row_key: t.row_key ?? [],
    checks: t.checks ?? [],
    regions: t.regions ?? [],
    default_method: t.default_method ?? "smart",
  };
}

type Draft = SchemaField & { detail?: boolean };
interface Props {
  structure: Structure;
  rows: Draft[];
  value: RuleSettings;
  change: (next: RuleSettings) => void;
}

export function TemplateRules({ structure, rows, value: v, change }: Props) {
  const zh = useI18n().lang === "zh";
  const valid = rows.filter((r) => r.label.trim());
  const detail = valid.filter((r) => structure === "records" || (structure === "master_detail" && r.detail));
  const main = valid.filter((r) => !r.detail && r.type === "Number");
  const addends = detail.filter((r) => r.type === "Number");
  const label = (key: string) => valid.find((r) => r.key === key)?.label ?? key;
  const options = (list: Draft[]) =>
    list.map((f) => (
      <option key={f.key} value={f.key}>
        {f.label}
      </option>
    ));
  function setCheck(i: number, patch: Partial<Template["checks"][number]>) {
    change({ ...v, checks: v.checks.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  }
  function setRegion(i: number, next: Region | null) {
    const regions = next
      ? v.regions.map((r, j) => (j === i ? next : r))
      : v.regions.filter((_, j) => j !== i);
    change({ ...v, regions, default_method: regions.length ? v.default_method : "smart" });
  }
  if (structure === "single" && !v.regions.length) return null;
  return (
    <details className="template-rules">
      <summary>{zh ? "匹配、取值与校验规则" : "Matching, extraction and checks"}</summary>
      <div className="region-form">
        {!!v.regions.length && (
          <label>
            {zh ? "默认提取方式" : "Default method"}
            <select
              className="select-control"
              value={v.default_method}
              onChange={(e) =>
                change({ ...v, default_method: e.target.value as RuleSettings["default_method"] })
              }
            >
              <option value="fixed">{zh ? "固定区域" : "Fixed areas"}</option>
              <option value="smart">{zh ? "智能提取" : "Smart extraction"}</option>
            </select>
          </label>
        )}
        {detail.length > 0 && (
          <>
            <strong>{zh ? "唯一标识列" : "Unique row key"}</strong>
            <div className="record-actions">
              {detail.map((f) => (
                <label key={f.key} className="region-check">
                  <input
                    type="checkbox"
                    checked={v.row_key.includes(f.key)}
                    onChange={(e) =>
                      change({
                        ...v,
                        row_key: e.target.checked
                          ? [...v.row_key, f.key]
                          : v.row_key.filter((k) => k !== f.key),
                      })
                    }
                  />
                  {f.label}
                </label>
              ))}
            </div>
            <p>
              {zh
                ? "未勾选时按原文依据匹配，重复键需人工确认。"
                : "Without a key, rows are matched by source. Duplicate keys require review."}
            </p>
          </>
        )}
        {structure === "master_detail" && (
          <>
            <div className="region-line">
              <strong>{zh ? "合计校验" : "Check totals"}</strong>
              <button
                type="button"
                className="inline-action"
                disabled={!main.length || !addends.length}
                onClick={() => {
                  const pair = main
                    .flatMap((m) => addends.map((a) => ({ document_field: m.key, row_field: a.key })))
                    .find(
                      (p) =>
                        !v.checks.some(
                          (c) => p.document_field === c.document_field && p.row_field === c.row_field,
                        ),
                    );
                  if (pair)
                    change({ ...v, checks: [...v.checks, { kind: "sum", ...pair, tolerance: "0.01" }] });
                }}
              >
                {zh ? "添加校验" : "Add check"}
              </button>
            </div>
            {(!main.length || !addends.length) && (
              <p>{zh ? "基本信息和明细各需一个数字字段。" : "Select a numeric field at both levels."}</p>
            )}
            {v.checks.map((c, i) => (
              <div key={i} className="region-pair check-pair">
                <label>
                  {zh ? "主表总额" : "Main total"}
                  <select
                    className="select-control"
                    value={c.document_field}
                    onChange={(e) => setCheck(i, { document_field: e.target.value })}
                  >
                    {options(main)}
                  </select>
                </label>
                <label>
                  {zh ? "明细合计列" : "Sum of"}
                  <select
                    className="select-control"
                    value={c.row_field}
                    onChange={(e) => setCheck(i, { row_field: e.target.value })}
                  >
                    {options(addends)}
                  </select>
                </label>
                <label>
                  {zh ? "允许差额" : "Tolerance"}
                  <input
                    className="field-input"
                    inputMode="decimal"
                    maxLength={24}
                    value={c.tolerance}
                    onChange={(e) => setCheck(i, { tolerance: e.target.value })}
                  />
                </label>
                <button
                  type="button"
                  className="inline-action"
                  onClick={() => change({ ...v, checks: v.checks.filter((_, j) => j !== i) })}
                >
                  {zh ? "移除校验" : "Remove check"}
                </button>
              </div>
            ))}
          </>
        )}
        {!!v.regions.length && (
          <>
            <strong>{zh ? "定位文字与选区" : "Labels and regions"}</strong>
            <p>
              {zh
                ? "分享模板时会包含以下文字。请检查表头、标签和停止条件。"
                : "Check the headers, labels and stop values included when sharing."}
            </p>
            {v.regions.map((r, i) => (
              <div className="rule-item" key={r.id}>
                <div className="region-line">
                  <span>
                    {r.kind === "table"
                      ? zh
                        ? "动态表格"
                        : "Table"
                      : label(r.key) +
                        " · " +
                        (r.kind === "label" ? (zh ? "标签" : "Label") : zh ? "固定位置" : "Fixed position")}
                  </span>
                  <button type="button" className="inline-action" onClick={() => setRegion(i, null)}>
                    {zh ? "移除定位规则" : "Remove rule"}
                  </button>
                </div>
                {r.kind === "label" && (
                  <div className="region-pair">
                    <label>
                      {zh ? "原文标签" : "Source label"}
                      <input
                        className="field-input"
                        value={r.anchor.text}
                        onChange={(e) =>
                          setRegion(i, { ...r, anchor: { ...r.anchor, text: e.target.value } })
                        }
                      />
                    </label>
                    <label>
                      {zh ? "取值方向" : "Position"}
                      <select
                        className="select-control"
                        value={r.anchor.side}
                        onChange={(e) =>
                          setRegion(i, {
                            ...r,
                            anchor: { ...r.anchor, side: e.target.value === "right" ? "right" : "below" },
                          })
                        }
                      >
                        <option value="right">{zh ? "右侧" : "Right"}</option>
                        <option value="below">{zh ? "下方" : "Below"}</option>
                      </select>
                    </label>
                  </div>
                )}
                {r.kind === "table" && (
                  <>
                    {r.header && (
                      <div className="region-pair">
                        {r.header.map((h, j) => (
                          <label key={j}>
                            {label(r.columns[j].key)}
                            <input
                              className="field-input"
                              value={h}
                              onChange={(e) =>
                                setRegion(i, {
                                  ...r,
                                  header: r.header!.map((v, k) => (k === j ? e.target.value : v)),
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                    )}
                    <div className="region-pair">
                      <label>
                        {zh ? "结束标签" : "Stop labels"}
                        <input
                          className="field-input"
                          value={r.stop_labels.join(",")}
                          onBlur={() =>
                            setRegion(i, {
                              ...r,
                              stop_labels: r.stop_labels.map((v) => v.trim()).filter(Boolean),
                            })
                          }
                          onChange={(e) => setRegion(i, { ...r, stop_labels: e.target.value.split(/[,，]/) })}
                        />
                      </label>
                      <label>
                        {zh ? "记录起始列" : "First column"}
                        <select
                          className="select-control"
                          value={r.row_start_key}
                          onChange={(e) => setRegion(i, { ...r, row_start_key: e.target.value })}
                        >
                          {r.columns.map((c) => (
                            <option key={c.key} value={c.key}>
                              {label(c.key)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </details>
  );
}
