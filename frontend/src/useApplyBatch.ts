import { useEffect, useMemo, useRef, useState } from "react";
import { syncTargets, type SyncMode } from "./incremental";
import {
  batchScope,
  sameRule,
  consentToken,
  planBatch,
  ruleKey,
  validatePlan,
  type BatchPlan,
} from "./batchScope";
import {
  commitTrial,
  failedIds,
  previewTarget,
  restoreBatch,
  runBatch,
  type BatchIO,
  type BatchTrial,
  type Report,
} from "./batchRunner";
import { operationMessage } from "./clientV2";
import { retireTrial, runExtraction, validateTrial } from "./extraction";
import { modelLabel, type ModelAccess } from "./smartRequest";
import type { Method } from "./typesV2";
import { isV2 } from "./resultReducer";
import type { BatchRecord } from "./resultStore";
import type { DocState, Lang, TemplatePreset } from "./types";
import type { Session, Workspace } from "./useDocumentImport";

interface Context {
  w: Workspace;
  session: Session;
  checked: Set<string>;
  rule: (id: string) => TemplatePreset | undefined;
  lang: Lang;
  model: ModelAccess;
  notify: (s: string) => void;
}
type Setup = {
  method: Method;
  queue: DocState[];
  sample: string | null;
  preset: TemplatePreset;
  ids: Set<string>;
  explicit: boolean;
  retry?: boolean;
  syncKeys?: string[];
  syncMode?: SyncMode;
  approved: Map<string, string>;
  target?: string;
};
type Busy = "preview" | "running" | "undo" | "resolving" | "";
export type Approve = NonNullable<Parameters<typeof commitTrial>[4]>;

function latest(history: BatchRecord[]) {
  const last = [...history].sort((a, b) => b.created - a.created)[0];
  return last ? history.filter((r) => r.batch_id === last.batch_id) : [];
}

export function useApplyBatch(context: Context) {
  const { session, lang } = context,
    zh = lang === "zh";
  const current = useRef(context);
  current.current = context;
  const controller = useRef<AbortController | null>(null);
  const [setup, setSetup] = useState<Setup>();
  const [plan, setPlan] = useState<BatchPlan>();
  const [trial, setTrial] = useState<BatchTrial>();
  const [history, setHistory] = useState<BatchRecord[]>([]);
  const [results, setResults] = useState<Report[]>();
  const [progress, setProgress] = useState<Map<string, Report | null>>(new Map());
  const [busy, setBusy] = useState<Busy>("");
  const [message, setMessage] = useState("");
  const [visible, setVisible] = useState(false);
  const [resolving, setResolving] = useState<BatchTrial>();
  const enabled = !!session.caps?.features.batch_apply;
  const scope = useMemo(
    () => (setup ? batchScope(setup.queue, setup.ids, setup.sample, setup.preset, setup.explicit) : null),
    [setup],
  );
  const target = setup?.target && scope?.selected.includes(setup.target) ? setup.target : scope?.selected[0];
  const model = context.model;
  const canPreview =
    !!target &&
    (setup?.method === "fixed" || (model.enabled && !!modelLabel(model.config))) &&
    !scope?.needs_consent.some((id) => !setup?.approved.has(id));
  const get = (id: string) => current.current.w.docsRef.current.find((d) => d.doc_id === id);

  async function refreshHistory() {
    const { session } = current.current;
    if (!session.db.current) return;
    try {
      setHistory(latest(await session.db.current.batches(session.sessionId)));
    } catch {
      session.setProblem("SAVE_FAILED");
    }
  }
  useEffect(() => {
    if (enabled && session.sessionId) void refreshHistory();
  }, [enabled, session.sessionId]);
  useEffect(() => () => controller.current?.abort(), []);

  function io(p: BatchPlan): BatchIO {
    const check = () => {
      const now = current.current;
      const t = now.rule(p.template_snapshot.id);
      if (
        !t ||
        ruleKey(t) !== p.template_fingerprint ||
        (p.method === "smart" && p.provider_config_revision !== now.model.revision)
      )
        throw new Error("REVISION_CONFLICT");
      if (p.sample_id) {
        const d = get(p.sample_id);
        if (!isV2(d) || d.active_job_id) throw new Error("REVISION_CONFLICT");
        validatePlan({ ...p, selected_ids: [] }, [d], t, p.method === "smart" ? now.model.revision : 0);
      }
    };
    return {
      get,
      check,
      extract: (base, key, intent, signal) =>
        runExtraction(current.current.session, base, lang, signal, {
          requestId: key,
          batchId: p.batch_id,
          sampleId: p.sample_id,
          selectedIds: intent === "preview" ? p.selected_ids : undefined,
          method: p.method,
          config: current.current.model.config,
          configRevision: p.provider_config_revision,
          targets: p.per_doc_baselines[base.doc_id].targets,
          force: p.sync_mode === "force",
          intent: p.sync_keys ? "incremental" : intent,
          preset: p.template_snapshot,
          allowPartial: p.per_doc_baselines[base.doc_id].allowPartial,
        }),
      validate: validateTrial,
      release: (t, applied) => retireTrial(current.current.session, t, applied),
      commit: async ({ next, undo }, t, batch, signal) => {
        await current.current.session.commitAtomic(undo.before, next, {
          undo,
          job: { ...t.job, status: "applied" },
          batch,
          signal,
        });
      },
      record: async (record) => {
        await current.current.session.db.current?.recordBatch(record);
      },
      onProgress: (id, report) => setProgress((prev) => new Map(prev).set(id, report ?? null)),
    };
  }

  function begin(kind: Busy) {
    if (controller.current) return;
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(kind);
    setMessage("");
    return ctrl;
  }
  function finish(ctrl: AbortController) {
    if (controller.current === ctrl) {
      setBusy("");
      controller.current = null;
    }
  }
  function release() {
    if (trial) void retireTrial(session, trial);
    for (const r of results ?? []) if (r.held) void retireTrial(session, r.held);
    setResolving(undefined);
    setTrial(undefined);
  }
  function open(
    preset: TemplatePreset,
    sample: string | null,
    ids?: Set<string>,
    retry = false,
    method: Method = preset.default_method ?? "smart",
    syncKeys?: string[],
    syncMode: SyncMode = "pending",
  ) {
    if (controller.current) {
      setVisible(true);
      return;
    }
    release();
    const queue = current.current.w.docsRef.current.filter(
      (d) => !syncKeys || (isV2(d) && sameRule(d, preset) && !!syncTargets(d, syncKeys, syncMode).length),
    );
    const checked = current.current.checked;
    const selected = new Set(ids ?? (syncKeys && !checked.size ? queue.map((d) => d.doc_id) : checked));
    if (sample && !queue.some((d) => d.doc_id === sample)) {
      context.notify(operationMessage(new Error("REVISION_CONFLICT"), zh));
      return;
    }
    setSetup({
      queue,
      sample,
      method,
      syncKeys,
      syncMode,
      preset: structuredClone(preset),
      ids: selected,
      explicit: !!ids || !!selected.size,
      retry,
      approved: new Map(),
    });
    setPlan(undefined);
    setResults(undefined);
    setProgress(new Map());
    setMessage("");
    setVisible(true);
  }
  function close() {
    setVisible(false);
    if (busy === "running" || busy === "undo" || busy === "resolving") return;
    controller.current?.abort();
    release();
    setSetup(undefined);
    setPlan(undefined);
    setResults(undefined);
  }
  function select(ids: Set<string>, recommend = false) {
    if (!setup || busy || trial || setup.retry) return;
    const approved = new Map([...setup.approved].filter(([id]) => ids.has(id)));
    setSetup({ ...setup, ids, explicit: !recommend, approved });
    setMessage("");
  }
  function approve(id: string, allow: boolean) {
    const d = setup?.queue.find((d) => d.doc_id === id);
    if (!setup || !isV2(d) || busy || trial) return;
    const approved = new Map(setup.approved);
    if (allow) approved.set(id, consentToken(d, setup.preset));
    else approved.delete(id);
    setSetup({ ...setup, approved });
  }
  function selectMethod(method: Method) {
    if (setup && !busy && !trial) {
      setSetup({ ...setup, method });
      setMessage("");
    }
  }
  function previewOn(id: string) {
    if (setup && !busy && !trial) {
      setSetup({ ...setup, target: id });
      setMessage("");
    }
  }
  function back() {
    if (busy) return;
    if (resolving) {
      setResolving(undefined);
      setMessage("");
      return;
    }
    if (trial) void retireTrial(session, trial);
    setTrial(undefined);
    setPlan(undefined);
    setMessage("");
  }
  async function preview() {
    if (!setup || !scope || !canPreview || !target || trial) return;
    const ctrl = begin("preview");
    if (!ctrl) return;
    try {
      const revision = setup.method === "smart" ? model.revision : 0;
      const p = planBatch(
        scope,
        setup.preset,
        setup.approved,
        revision,
        setup.method,
        setup.syncKeys,
        setup.syncMode,
      );
      validatePlan(p, current.current.w.docsRef.current, setup.preset, revision);
      const staged = await previewTarget(p, target, io(p), ctrl.signal);
      if (ctrl.signal.aborted) {
        await retireTrial(session, staged);
        return;
      }
      setPlan(p);
      setTrial(staged);
    } catch (e) {
      if (!ctrl.signal.aborted) setMessage(operationMessage(e, zh));
    } finally {
      finish(ctrl);
    }
  }
  async function run(approved: Approve) {
    if (!plan || !trial || !setup) return;
    const ctrl = begin("running");
    if (!ctrl) return;
    setProgress(new Map());
    try {
      const items = await runBatch(plan, trial, io(plan), ctrl.signal, approved);
      setTrial(undefined);
      setResults(items);
      await refreshHistory();
      if (!session.db.current)
        setHistory(
          items.map((r) => ({
            session_id: plan.session_id,
            batch_id: plan.batch_id,
            created: plan.created,
            sample_id: plan.sample_id ?? "",
            doc_id: r.doc_id,
            rows: r.rows,
            status: r.status,
            skipped: r.protectedCount,
            code: r.code,
            template_id: plan.template_snapshot.id,
            method: plan.method,
            sync_keys: plan.sync_keys,
            sync_mode: plan.sync_mode,
          })),
        );
    } catch (e) {
      setMessage(operationMessage(e, zh));
      setVisible(true);
    } finally {
      finish(ctrl);
    }
  }
  async function resolve(approved: Approve) {
    if (!plan || !resolving) return;
    const ctrl = begin("resolving");
    if (!ctrl) return;
    try {
      const r = await commitTrial(plan, resolving, io(plan), ctrl.signal, approved);
      setResults((items) => items?.map((old) => (old.doc_id === r.doc_id ? r : old)));
      setResolving(undefined);
      await refreshHistory();
    } catch (e) {
      setMessage(operationMessage(e, zh));
    } finally {
      finish(ctrl);
    }
  }
  function retry() {
    const seed = history[0];
    const rule = setup?.preset ?? (seed?.template_id ? context.rule(seed.template_id) : null);
    if (!rule) {
      context.notify(operationMessage(new Error("MISSING_TEMPLATE"), zh));
      return;
    }
    const ids = results
      ? failedIds(results)
      : history.filter((i) => i.status === "failed").map((r) => r.doc_id);
    if (ids.length)
      open(
        rule,
        setup?.sample ?? (seed?.sample_id || null),
        new Set(ids),
        true,
        setup?.method ?? seed?.method,
        setup?.syncKeys ?? seed?.sync_keys,
        setup?.syncMode ?? seed?.sync_mode,
      );
  }

  const canUndo = history.some((item) => {
    const d = get(item.doc_id),
      u = d?.batchUndoEntry;
    return (
      ["committed", "partial"].includes(item.status) &&
      u?.batch_id === item.batch_id &&
      (!u.whole || d?.result_revision === u.after_revision)
    );
  });
  async function undo() {
    const list = history.filter((item) => ["committed", "partial"].includes(item.status));
    if (
      !list.length ||
      !window.confirm(
        zh
          ? "撤销最近一次批量应用？后续修改的目标会保留。"
          : "Undo the last batch? Later changes will be kept.",
      )
    )
      return;
    const ctrl = begin("undo");
    if (!ctrl) return;
    let done = 0,
      skipped = 0,
      protectedCount = 0;
    try {
      for (const item of list) {
        const d = get(item.doc_id);
        if (!isV2(d) || !d.batchUndoEntry || d.batchUndoEntry.batch_id !== item.batch_id) {
          skipped++;
          continue;
        }
        try {
          const restored = restoreBatch(d, d.batchUndoEntry);
          await session.commitAtomic(d, restored.next, {
            batch: { ...item, status: "undone", skipped: restored.skipped },
          });
          protectedCount += restored.skipped;
          done++;
        } catch {
          skipped++;
        }
      }
      const message = zh
        ? "已撤销 " +
          done +
          " 份" +
          (skipped ? "，跳过已更改的 " + skipped + " 份" : "") +
          (protectedCount ? "，保留 " + protectedCount + " 格后续修改" : "")
        : "Undone " +
          done +
          (skipped ? " · Kept " + skipped + " changed documents" : "") +
          (protectedCount ? " · Kept " + protectedCount + " later edits" : "");
      context.notify(message);
      release();
      setSetup(undefined);
      setVisible(false);
      setPlan(undefined);
      setResults(undefined);
      setHistory([]);
    } finally {
      finish(ctrl);
    }
  }
  return {
    enabled,
    visible,
    model,
    selectMethod,
    show: () => setVisible(true),
    setup,
    scope,
    target,
    canPreview,
    busy,
    results,
    message,
    history,
    canUndo,
    plan,
    progress,
    trial: resolving ?? trial,
    resolving,
    open,
    close,
    select,
    approve,
    previewOn,
    preview,
    run,
    resolve,
    inspect: (t: BatchTrial) => {
      setResolving(t);
      setMessage("");
    },
    back,
    undo,
    retry,
    stop: () => controller.current?.abort(),
    refreshHistory,
  };
}

export type BatchTool = ReturnType<typeof useApplyBatch>;
