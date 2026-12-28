import { IS_DEMO_MODE, loadDemoOrders } from "../config";
import { useEffect, useRef, useState } from "react";
import { operationMessage } from "../clientV2";
import { retireTrial, runExtraction, suggestLayout, validateTrial, type Trial } from "../extraction";
import { enCount, useI18n } from "../i18n";
import { attachResult, blockers, hasResult, isProtected, restoreUndo, transition } from "../resultReducer";
import { mergeCandidate } from "../rowAlignment";
import { sampleTemplate, type SelectionDraft } from "../selection";
import { templateFromGrid } from "../tableDraft";
import type { ResultDoc, Snapshot, UndoEntry } from "../typesV2";
import type { Session } from "../useDocumentImport";
import type { SelectionTool } from "../useSelection";
import type { FocusRequest } from "./PdfPane";
import { RecordTable, type Change } from "./RecordTable";
import { TableSettings } from "./TableSettings";

export interface PreviewProps {
  session: Session;
  focus: FocusRequest | null;
  onSelect: (id: string, key: string, row_id: string | null, index?: number, original?: boolean) => void;
  onImport: (
    p: SelectionDraft,
    preview: Snapshot,
    trial: Trial | null,
    signal: AbortSignal,
    name?: string,
  ) => Promise<void>;
}
type Props = PreviewProps & { doc: ResultDoc; tool: SelectionTool };

export function TableEditor({ doc, tool, session, focus, onSelect, onImport }: Props) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const state = tool.session!,
    g = state.grid!,
    p = state.pick!,
    result = state.preview;
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [undo, setUndo] = useState<UndoEntry>();
  const [save, setSave] = useState(false);
  const [name, setName] = useState("");
  const [replace, setReplace] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const heading = useRef<HTMLElement>(null);
  const previewing = !!result;
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [previewing]);
  const active = useRef<AbortController | null>(null);
  const staged = useRef<Trial | null>(null);
  const current = useRef({ g, p, doc, result, tool });
  current.current = { g, p, doc, result, tool };
  const carry =
    doc.structure === "single" && hasResult(doc) && !blockers(doc).length ? doc.template_snapshot : null;
  const [preserve, setPreserve] = useState(!!carry);
  const needsReplace = hasResult(doc) && !(carry && preserve);
  const protectedCount = [doc.fields, ...doc.rows.map((r) => r.fields)].reduce(
    (n, fields) => n + Object.values(fields).filter(isProtected).length,
    0,
  );
  const stale = p.result_revision !== doc.result_revision || p.base_revision !== doc.base_revision;
  const uncertain = !!result && (!!blockers(result).length || !result.rows.length);
  function discard(applied = false) {
    if (staged.current) void retireTrial(session, staged.current, applied);
    staged.current = null;
  }
  useEffect(
    () => () => {
      active.current?.abort();
      discard();
    },
    [],
  );
  function cancel() {
    active.current?.abort();
    active.current = null;
    setBusy("");
    if (!result) tool.setGrid(g);
  }
  async function run(label: string, work: (signal: AbortSignal) => Promise<void>) {
    if (active.current || stale) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(label);
    setMessage("");
    try {
      await work(controller.signal);
    } catch (e) {
      if (controller.signal.aborted) return;
      setMessage(operationMessage(e, zh));
      if (!result) tool.setGrid(g);
    } finally {
      if (controller === active.current) {
        setBusy("");
        active.current = null;
      }
    }
  }
  function preview() {
    void run(zh ? "正在本地提取…" : "Extracting locally…", async (signal) => {
      tool.setGrid(g, true);
      const template = templateFromGrid(g, preserve ? carry : null);
      const preset = sampleTemplate(template);
      const carryMain = !!carry && preserve;
      const trial = IS_DEMO_MODE
        ? null
        : await runExtraction(session, doc, lang, signal, {
            preset,
            targets: carryMain
              ? template.row_schema.map((f) => ({ key: f.key, scope: "row", row_id: null }))
              : undefined,
          });
      const candidate = trial ? trial.candidate : (await loadDemoOrders()).demoTable(doc, p, g, template);
      if (signal.aborted || current.current.p !== p) {
        if (trial) void retireTrial(session, trial);
        return;
      }
      staged.current = trial;
      try {
        const { next } = mergeCandidate(current.current.doc, trial?.base ?? doc, candidate, {
          preset,
          origin: "sample",
          allowPartial: true,
          allowZero: true,
          replace: needsReplace,
          carryMain,
        });
        setAccepted(false);
        setReplace(false);
        setUndo(undefined);
        tool.setGrid(g, true, next);
      } catch (e) {
        discard();
        throw e;
      }
    });
  }
  function accept() {
    void run(zh ? "正在检查原文…" : "Checking source…", async (signal) => {
      const trial = staged.current;
      if (!trial && !IS_DEMO_MODE) throw new Error("CANDIDATE_EXPIRED");
      if (trial) await validateTrial(trial, signal);
      if (signal.aborted) return;
      const snapshot = current.current.result;
      if (!snapshot || snapshot !== result || current.current.p !== p) throw new Error("REVISION_CONFLICT");
      await onImport(p, snapshot, trial, signal, save ? name.trim() : undefined);
      discard(true);
    });
  }
  function reset(header?: number) {
    if (
      !window.confirm(
        zh
          ? "重新检测列线将重置列名与类型，继续？"
          : "Detecting columns again will reset labels and types. Continue?",
      )
    )
      return;
    void run(zh ? "正在检查表头…" : "Checking headers…", async (signal) => {
      tool.setGrid(g, true);
      const next = await suggestLayout(doc, p, lang, signal, header);
      if (!signal.aborted) tool.setGrid(next);
    });
  }
  const change: Change = (_, action) => {
    if (busy || !current.current.result) return false;
    try {
      const { next, undo } = transition(current.current.result, action);
      current.current.result = next;
      setUndo(undo);
      setMessage("");
      setAccepted(false);
      tool.setGrid(g, true, next);
      return true;
    } catch (e) {
      setMessage(operationMessage(e, zh));
      return false;
    }
  };
  const view = result ? attachResult({ ...doc, undoEntry: undefined }, result, undo) : null;
  return (
    <aside
      className="data-pane region-editor table-editor"
      aria-label={zh ? "框选建表" : "Table from selection"}
    >
      <div className="pane-header">
        <strong ref={heading} tabIndex={-1}>
          {previewing ? (zh ? "预览结果" : "Preview results") : zh ? "框选建表" : "Table from selection"}
        </strong>
        <button className="btn btn-sm" onClick={tool.close}>
          {zh ? "取消" : "Cancel"} <kbd>Esc</kbd>
        </button>
      </div>
      {view && result ? (
        <div className="grid-preview" inert={!!busy}>
          <RecordTable
            preview
            doc={view}
            docs={[view]}
            change={change}
            focus={focus}
            onSelect={onSelect}
            onUndo={() => {
              if (undo) {
                tool.setGrid(g, true, restoreUndo(result, undo));
                setUndo(undefined);
                setAccepted(false);
              }
            }}
            onExport={() => {}}
            onNext={() => {}}
            onVerify={() => {}}
          />
          <div className="preview-options region-form">
            {needsReplace && (
              <label className="region-check">
                <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                {zh
                  ? "替换本文件现有结果（" +
                    doc.rows.length +
                    " 行，" +
                    protectedCount +
                    " 个受保护值），可撤销"
                  : "Replace this file’s results (" +
                    enCount(doc.rows.length, "row") +
                    ", " +
                    enCount(protectedCount, "protected cell") +
                    "). Undo available."}
              </label>
            )}
            {uncertain && (
              <label className="region-check">
                <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                {result.rows.length
                  ? zh
                    ? "将未解决的结果保留在工作区，稍后核对"
                    : "Keep incomplete results for further review"
                  : zh
                    ? "已核对原文，确认没有记录"
                    : "I checked the source and confirm there are no rows"}
              </label>
            )}
            <label className="region-check">
              <input type="checkbox" checked={save} onChange={(e) => setSave(e.target.checked)} />
              {IS_DEMO_MODE
                ? zh
                  ? "本次演示中另存模板"
                  : "Save a copy for this demo"
                : zh
                  ? "另存为常用模板"
                  : "Also save a reusable template"}
            </label>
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
        </div>
      ) : (
        <div className="region-body" inert={!!busy}>
          <TableSettings
            grid={g}
            carry={carry}
            preserve={preserve}
            onCarry={setPreserve}
            change={tool.setGrid}
            reset={reset}
          />
        </div>
      )}
      {(stale || message) && (
        <p className="grid-error" role="alert">
          {stale ? operationMessage(new Error("REVISION_CONFLICT"), zh) : message}
        </p>
      )}
      <div className="data-footer">
        {busy ? (
          <>
            <span role="status">{busy}</span>
            <button className="btn btn-sm" onClick={cancel}>
              {zh ? "停止" : "Stop"}
            </button>
          </>
        ) : result ? (
          <>
            <button
              className="btn btn-sm"
              onClick={() => {
                discard();
                setMessage("");
                tool.setGrid(g);
              }}
            >
              {zh ? "返回调整" : "Adjust columns"}
            </button>
            <button
              key="use"
              className="btn btn-primary"
              disabled={
                stale || (save && !name.trim()) || (needsReplace && !replace) || (uncertain && !accepted)
              }
              onClick={accept}
            >
              {zh ? "使用这份结果" : "Use results"}
            </button>
          </>
        ) : (
          <>
            <button className="btn btn-sm" onClick={() => tool.setGrid(undefined)}>
              {zh ? "返回选区" : "Back to selection"}
            </button>
            <button
              key="preview"
              className="btn btn-primary"
              onClick={preview}
              disabled={stale || !g.columns.some((c) => c.include)}
            >
              {g.needsConfirmation
                ? zh
                  ? "确认列线并预览"
                  : "Confirm dividers and preview"
                : zh
                  ? "预览结果"
                  : "Preview"}
            </button>
          </>
        )}
      </div>
    </aside>
  );
}
