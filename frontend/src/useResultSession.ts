import { useCallback, useEffect, useRef, useState } from "react";
import { readCapabilities } from "./capabilities";
import { fetchDocument, fetchSessionDocuments, request } from "./api";
import { recoverLayer } from "./requestRecovery";
import { liveDocuments, lookupRequest, readDocument } from "./clientV2";
import { fromWire, imported, refreshSource, type LayerChange } from "./documentV2";
import { IS_DEMO_MODE } from "./config";
import {
  loadCustomSchemas,
  mergeWarnings,
  type PersistedDocSnapshot,
  type SessionDocsSnapshot,
} from "./fieldUtils";
import { legacySnapshot, readLegacySessions, saveSessionSnapshot } from "./legacySession";
import {
  attachResult,
  hasResult,
  isV2,
  makeResult,
  migrateSingle,
  restoreUndo,
  transition,
} from "./resultReducer";
import { openResultStore, type ResultStore, type JobRecord, type CommitOptions } from "./resultStore";
import { isExtended, templateDefinition } from "./templateV2";
import type { DocState, TemplatePreset } from "./types";
import type { Capabilities, ResultDoc, Snapshot } from "./typesV2";
import type { useDocuments } from "./useDocuments";

type Workspace = Pick<
  ReturnType<typeof useDocuments>,
  "docs" | "docsRef" | "setDocs" | "activeId" | "replaceDocs" | "patch"
>;
const preference = "citegrid_view_v2";

function capabilities(signal: AbortSignal) {
  return readCapabilities(async () =>
    (await request("/api/v2/capabilities", { signal, cache: "no-store" })).json(),
  );
}

function legacyTemplate(s: PersistedDocSnapshot, templates: TemplatePreset[]) {
  const t = templates.find((t) => t.id === s.template_id);
  if (t && !isExtended(t) && Object.keys(s.fields).every((k) => t.schema.some((f) => f.key === k))) return t;
  // Lost template or fields deleted since the last backup. Keep the original key space isolated.
  return {
    name: s.filename,
    name_en: s.filename,
    id: "session_legacy_" + s.doc_id,
    schema: Object.entries(s.fields).map(([key, c]) => ({
      key,
      label: key,
      desc: "",
      type: Array.isArray(c.value)
        ? ("List" as const)
        : typeof c.value === "number"
          ? ("Number" as const)
          : ("String" as const),
    })),
  };
}

export function useResultSession(
  w: Workspace,
  loading: boolean,
  templates: TemplatePreset[],
  activeTemplateId: string,
  selectTemplate: (id: string) => void,
  notify: (message: string) => void,
  zh: boolean,
) {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [hydrated, setHydrated] = useState(IS_DEMO_MODE);
  const [problem, setProblem] = useState("");
  const [archives, setArchives] = useState<Snapshot[]>([]);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const db = useRef<ResultStore | null>(null);
  const pending = useRef<PersistedDocSnapshot[]>([]);
  const persisted = useRef(new Map<string, number>());
  const writes = useRef(Promise.resolve());
  const dirty = useRef(false);
  const [legacyCopies, setLegacyCopies] = useState<SessionDocsSnapshot[]>([]);
  const [unsavedLegacy, setUnsavedLegacy] = useState<SessionDocsSnapshot>();
  const legacyBlocked = useRef(false);
  const storeUnavailable = useRef(false);
  const failed = useRef(new Set<string>());
  const unsaved = useRef(new Map<string, { next: Snapshot; options: CommitOptions }>());
  const scheduled = useRef(new Map<string, number>());
  const opts = useRef({ templates, w, selectTemplate });
  opts.current = { templates, w, selectTemplate };

  useEffect(() => {
    if (IS_DEMO_MODE || loading || hydrated) return;
    const ctrl = new AbortController();
    const signal = ctrl.signal;
    async function restore() {
      let local: Snapshot[] = [];
      let unavailable: Pick<Snapshot, "session_id" | "doc_id">[] = [];
      const oldCopies = readLegacySessions(() => {
        if (!signal.aborted) setProblem("CORRUPT_SNAPSHOT");
      });
      storeUnavailable.current = false;
      try {
        const store = await openResultStore();
        if (signal.aborted) {
          store.close();
          return;
        }
        db.current = store;
        const all = await store.readAll();
        local = all.results;
        unavailable = all.unavailable;
        if (all.invalid.length) setProblem("CORRUPT_SNAPSHOT");
      } catch {
        if (!signal.aborted) {
          db.current?.close();
          db.current = null;
          storeUnavailable.current = true;
          setProblem("SAVE_FAILED");
        }
      }
      if (signal.aborted) return;
      const occupied = new Set(
        [...local, ...unavailable].map((d) => JSON.stringify([d.session_id, d.doc_id])),
      );
      const availableLegacy = oldCopies
        .map((s) => ({
          ...s,
          docs: s.docs.filter((d) => !occupied.has(JSON.stringify([s.session_id, d.doc_id]))),
        }))
        .filter((s) => s.docs.length);
      setLegacyCopies(availableLegacy);
      const caps = await capabilities(signal);
      const manifest = caps?.features.image_import ? await liveDocuments(signal) : null;
      const session = manifest
        ? { session_id: manifest.session_id, doc_ids: manifest.documents.map((d) => d.doc_id) }
        : await fetchSessionDocuments(signal);
      if (signal.aborted) return;
      const v2 = caps?.features.results_v2;
      const sid = session.session_id;
      const suppressed = new Set(unavailable.filter((d) => d.session_id === sid).map((d) => d.doc_id));
      const saved = availableLegacy.find((s) => s.session_id === sid);
      legacyBlocked.current = oldCopies.some(
        (s) => s.session_id === sid && s.docs.length !== (saved?.docs.length ?? 0),
      );
      const current = local.filter((d) => d.session_id === sid && v2);
      // With an inaccessible results index we cannot prove that these IDs are legacy.
      // Keep their source copies downloadable. New imports may still be reviewed in memory.
      const legacy = storeUnavailable.current ? [] : (saved?.docs ?? []);
      const library = opts.current.templates;
      const custom = loadCustomSchemas();
      const definitions = library.map((t) =>
        t.builtin && custom[t.id] ? { ...t, schema: custom[t.id] } : t,
      );
      const remaining = local.filter((d) => !current.includes(d));
      const recovered: DocState[] = [];
      const unresolved: PersistedDocSnapshot[] = [];
      const live = new Set(session.doc_ids);
      const receipts = (await db.current?.jobs(sid).catch(() => [])) ?? [];
      const snapshots = new Map(current.map((s) => [s.doc_id, s]));
      const originals = new Map(legacy.map((s) => [s.doc_id, s]));
      const ids = Array.from(
        new Set([
          ...snapshots.keys(),
          ...originals.keys(),
          ...(storeUnavailable.current
            ? []
            : (manifest?.documents.map((d) => d.doc_id).filter((id) => !suppressed.has(id)) ?? [])),
        ]),
      );
      for (let i = 0; i < ids.length; i += 4) {
        await Promise.all(
          ids.slice(i, i + 4).map(async (id, index) => {
            const snap = snapshots.get(id);
            const prev = originals.get(id);
            try {
              if (!live.has(id)) throw new Error("SOURCE_MISSING");
              const wire = manifest ? await readDocument(id, signal) : undefined;
              const parsed = wire ? fromWire(wire) : await fetchDocument(id, signal);
              const document: DocState = {
                ...parsed,
                status: "parsed",
                fields: {},
                verified: false,
                warnings: mergeWarnings(parsed.warnings, prev?.warnings ?? []),
              };
              if (snap) {
                const store = db.current;
                const loadUndo = async (key?: string) => {
                  if (!key) return;
                  try {
                    return await store?.undo(sid, id, key);
                  } catch {
                    if (!signal.aborted) setProblem("CORRUPT_SNAPSHOT");
                    return undefined;
                  }
                };
                const undo = await loadUndo(snap.undo.last);
                const batch = snap.undo.batch === snap.undo.last ? undo : await loadUndo(snap.undo.batch);
                persisted.current.set(id, snap.result_revision);
                const change = wire
                  ? await recoverLayer(snap, wire.revision, receipts, (key) =>
                      lookupRequest<LayerChange & { doc_id: string }>(key, signal),
                    )
                  : undefined;
                const result = wire ? refreshSource(snap, wire, change) : attachResult(document, snap);
                recovered.push({
                  ...result,
                  undoEntry: result.undo.last === undo?.id ? undo : undefined,
                  batchUndoEntry: result.undo.batch === batch?.id ? batch : undefined,
                });
              } else if (prev && v2) {
                const template = legacyTemplate(prev, definitions);
                const migrated = template.schema.length
                  ? migrateSingle(sid, prev, document, template, i + index)
                  : makeResult({
                      session_id: sid,
                      doc_id: id,
                      filename: parsed.filename,
                      template_snapshot: null,
                      queue_order: i + index,
                    });
                recovered.push(wire ? refreshSource(migrated, wire) : attachResult(document, migrated));
              } else if (prev) {
                recovered.push({
                  ...document,
                  ...prev,
                  warnings: document.warnings,
                  status:
                    prev.status === "extracting" ? (hasResult(prev) ? "extracted" : "parsed") : prev.status,
                });
              } else if (wire) {
                const active =
                  wire.kind === "pdf" && wire.pages.some((p) => p.source === "native")
                    ? definitions.find((t) => t.id === saved?.active_template_id)
                    : undefined;
                recovered.push(imported(wire, sid, active));
              }
            } catch {
              if (!signal.aborted && live.has(id)) setProblem("RESTORE_PENDING");
              if (snap) remaining.push(snap);
              if (prev) unresolved.push(prev);
            }
          }),
        );
        if (signal.aborted) return;
      }
      if (signal.aborted) return;
      pending.current = unresolved;
      if (unresolved.length) setProblem("RESTORE_PENDING");
      let selected = saved?.active_doc_id;
      if (v2) {
        try {
          const p = JSON.parse(localStorage.getItem(preference) ?? "null");
          if (p?.session_id === sid) selected = p.doc_id;
        } catch {
          setProblem("SAVE_FAILED");
        }
      }
      const { w, selectTemplate } = opts.current;
      const added = w.docsRef.current.filter((d) => !recovered.some((r) => r.doc_id === d.doc_id));
      recovered.sort(
        (a, b) => (a.queue_order ?? ids.indexOf(a.doc_id)) - (b.queue_order ?? ids.indexOf(b.doc_id)),
      );
      const target =
        added.find((d) => d.doc_id === w.activeId) ??
        recovered.find((d) => d.doc_id === selected) ??
        recovered[0];
      if (target?.template_id) selectTemplate(target.template_id);
      if (recovered.length) w.replaceDocs([...recovered, ...added], target?.doc_id);
      const loadedIds = new Set(recovered.map((d) => d.doc_id));
      setLegacyCopies(
        availableLegacy
          .map((s) =>
            s.session_id !== sid ? s : { ...s, docs: s.docs.filter((d) => !loadedIds.has(d.doc_id)) },
          )
          .filter((s) => s.docs.length),
      );
      setArchives(remaining.filter(hasResult));
      setSessionId(sid);
      setCaps(caps);
      setHydrated(true);
    }
    restore().catch(async () => {
      if (signal.aborted) return;
      setProblem("OFFLINE");
      try {
        setArchives((await db.current?.readAll())?.results.filter(hasResult) ?? []);
      } catch {
        /* no readable backup */
      }
    });
    return () => {
      ctrl.abort();
    };
  }, [attempt, loading, hydrated]);

  useEffect(
    () => () => {
      db.current?.close();
      db.current = null;
    },
    [],
  );

  const remember = useCallback((d: ResultDoc) => {
    const id = d.doc_id,
      rev = d.result_revision;
    if ((scheduled.current.get(id) ?? persisted.current.get(id) ?? -1) >= rev || failed.current.has(id))
      return;
    scheduled.current.set(id, rev);
    setSaving(true);
    const run = writes.current
      .then(async () => {
        if (failed.current.has(id)) return;
        const store = db.current;
        if (!store) throw new Error("SAVE_FAILED");
        const expected = persisted.current.get(id) ?? null;
        await store.commit(d, expected, { undo: d.undoEntry, batchUndo: d.batchUndoEntry });
        persisted.current.set(id, rev);
        if (expected === null && (await store.revision(d.session_id, id)) !== rev)
          throw new Error("REVISION_CONFLICT");
      })
      .catch((e: unknown) => {
        failed.current.add(id);
        dirty.current = true;
        setProblem(
          e instanceof Error && e.message === "REVISION_CONFLICT" ? "REVISION_CONFLICT" : "SAVE_FAILED",
        );
      })
      .finally(() => {
        if (scheduled.current.get(id) === rev) scheduled.current.delete(id);
        if (writes.current === run) setSaving(false);
      });
    writes.current = run;
  }, []);

  useEffect(() => {
    if (!hydrated || !sessionId || IS_DEMO_MODE) return;
    if (!caps?.features.results_v2) {
      try {
        if (legacyBlocked.current || storeUnavailable.current) {
          if (!w.docs.length) return;
          throw new Error("SAVE_FAILED");
        }
        saveSessionSnapshot(sessionId, activeTemplateId, w.activeId, w.docs, pending.current);
        setUnsavedLegacy(undefined);
      } catch (e) {
        try {
          const copy = legacySnapshot(sessionId, activeTemplateId, w.activeId, w.docs, pending.current);
          if (copy.docs.length) {
            setUnsavedLegacy(copy);
            dirty.current = true;
          }
        } catch {
          /* An incompatible document must never be serialized as v1. */
        }
        setProblem(
          e instanceof Error && e.message === "CORRUPT_SNAPSHOT" ? "CORRUPT_SNAPSHOT" : "SAVE_FAILED",
        );
      }
      return;
    }
    try {
      localStorage.setItem(preference, JSON.stringify({ session_id: sessionId, doc_id: w.activeId }));
    } catch {
      setProblem("SAVE_FAILED");
    }
    // A freshly uploaded legacy PDF can be adopted once a full template definition is available.
    const needsUpgrade = w.docs.filter((d) => !isV2(d) && d.pages.length && !d.doc_id.startsWith("local_"));
    if (needsUpgrade.length) {
      const overrides = loadCustomSchemas();
      w.setDocs((all) =>
        all.map((d, index) => {
          if (!needsUpgrade.includes(d)) return d;
          const t = opts.current.templates.find((t) => t.id === d.template_id);
          if (!t)
            return attachResult(
              d,
              makeResult({
                doc_id: d.doc_id,
                filename: d.filename,
                session_id: sessionId,
                template_snapshot: null,
                queue_order: index,
                base_revision: 1,
                text_revision_by_page: Object.fromEntries(d.pages.map((p) => [p.page, 1])),
              }),
            );
          const def = templateDefinition({
            ...t,
            schema: t.builtin ? (overrides[t.id] ?? t.schema) : t.schema,
          });
          return attachResult(
            d,
            makeResult({
              doc_id: d.doc_id,
              session_id: sessionId,
              filename: d.filename,
              template_id: t.id,
              template_snapshot: def,
              queue_order: index,
              base_revision: 1,
              text_revision_by_page: Object.fromEntries(d.pages.map((p) => [p.page, 1])),
              fields: d.fields,
              run_state: hasResult(d) ? "complete" : "never",
            }),
          );
        }),
      );
    }
    w.docs.filter(isV2).forEach(remember);
  }, [
    hydrated,
    sessionId,
    caps,
    w.activeId,
    w.docs,
    w.setDocs,
    remember,
    activeTemplateId,
    attempt,
    archives,
  ]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current || saving || problem === "SAVE_FAILED") {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saving, problem]);

  const capture = useCallback((base: Snapshot) => {
    const doc = opts.current.w.docsRef.current.find((d) => d.doc_id === base.doc_id);
    if (
      !isV2(doc) ||
      doc.session_id !== base.session_id ||
      doc.result_revision !== base.result_revision ||
      doc.base_revision !== base.base_revision ||
      doc.active_job_id
    )
      throw new Error("REVISION_CONFLICT");
    return doc;
  }, []);

  const claim = useCallback(
    async (job: JobRecord, base: Snapshot) => {
      const doc = capture(base);
      const store = db.current;
      if (!store) {
        setProblem("SAVE_FAILED");
        if (job.method === "smart") throw new Error("SAVE_FAILED");
        return;
      }
      remember(doc);
      await writes.current;
      capture(base);
      if (failed.current.has(doc.doc_id)) throw new Error("SAVE_FAILED");
      try {
        await store.claim(job, base);
      } catch (e) {
        if (e instanceof Error && e.message === "JOB_CONFLICT") throw e;
        if (e instanceof Error && e.message === "REVISION_CONFLICT") {
          setProblem(e.message);
          throw e;
        }
        setProblem("SAVE_FAILED");
        throw new Error("SAVE_FAILED");
      }
    },
    [capture, remember],
  );

  /** An extraction, its receipt, binding, undo and optional batch report share a single transaction. */
  const commitAtomic = useCallback(
    async (base: Snapshot, next: Snapshot, options: CommitOptions) => {
      const current = capture(base);
      const { doc_id: id } = base;
      const store = db.current;
      if (store) remember(current);
      setSaving(true);
      const task = writes.current.then(async () => {
        const doc = capture(base);
        const result = attachResult(doc, next, options.undo);
        if (options.signal?.aborted) throw new Error("ABORTED");
        if (store) {
          if (failed.current.has(id) || persisted.current.get(id) !== base.result_revision)
            throw new Error("REVISION_CONFLICT");
          try {
            await store.commit(next, base.result_revision, { ...options, batchUndo: result.batchUndoEntry });
            persisted.current.set(id, next.result_revision);
            unsaved.current.delete(id);
            capture(base);
          } catch (e) {
            if (e instanceof Error && ["ABORTED", "JOB_CONFLICT"].includes(e.message)) throw e;
            if (e instanceof Error && e.message === "REVISION_CONFLICT") {
              failed.current.add(id);
              dirty.current = true;
              setProblem(e.message);
              throw e;
            }
            // Quota failure. Keep the complete patch in memory, including the receipt for a manual save retry.
            failed.current.add(id);
            dirty.current = true;
            setProblem("SAVE_FAILED");
            unsaved.current.set(id, {
              next,
              options: { ...options, batchUndo: result.batchUndoEntry, signal: undefined },
            });
            capture(base);
            opts.current.w.patch(id, () => result);
            throw new Error("SAVE_FAILED");
          }
        } else {
          dirty.current = true;
          setProblem("SAVE_FAILED");
        }
        opts.current.w.patch(id, () => result);
        if (opts.current.w.activeId === id && result.template_id)
          opts.current.selectTemplate(result.template_id);
      });
      const serial = task
        .catch(() => {})
        .finally(() => {
          if (writes.current === serial) setSaving(false);
        });
      writes.current = serial;
      await task;
    },
    [capture, remember],
  );

  async function retry() {
    if (
      problem === "REVISION_CONFLICT" ||
      problem === "RESTORE_PENDING" ||
      problem === "CORRUPT_SNAPSHOT" ||
      (storeUnavailable.current && !dirty.current)
    ) {
      if (
        !dirty.current ||
        window.confirm(
          zh
            ? "重新载入会放弃未保存的修改。已导出副本并继续？"
            : "Reload and discard unsaved changes after exporting a copy?",
        )
      ) {
        dirty.current = false;
        location.reload();
      }
      return;
    }
    try {
      if (!db.current) db.current = await openResultStore();
      await writes.current;
      for (const [id, { next, options }] of unsaved.current) {
        await db.current.commit(next, persisted.current.get(id) ?? null, options);
        unsaved.current.delete(id);
        persisted.current.set(id, next.result_revision);
      }
      failed.current.clear();
      dirty.current = false;
      setProblem("");
      setAttempt((n) => n + 1);
    } catch (e) {
      setProblem(
        e instanceof Error && e.message === "REVISION_CONFLICT" ? "REVISION_CONFLICT" : "SAVE_FAILED",
      );
    }
  }
  async function erase(s: Snapshot) {
    await writes.current;
    if (!db.current) throw new Error("SAVE_FAILED");
    await db.current.remove(
      s.session_id,
      s.doc_id,
      s.session_id === sessionId ? (persisted.current.get(s.doc_id) ?? s.result_revision) : s.result_revision,
    );
    unsaved.current.delete(s.doc_id);
    setArchives((items) => items.filter((item) => item !== s));
  }
  const change = useCallback(
    (id: string, action: Parameters<typeof transition>[1]) => {
      let success = false;
      try {
        opts.current.w.patch(id, (d) => {
          if (!isV2(d)) return d;
          const { next, undo } = transition(d, action);
          success = true;
          return attachResult(d, next, undo);
        });
      } catch (e) {
        notify(
          e instanceof Error && e.message === "INVALID_NUMBER"
            ? zh
              ? "请输入一个完整数字。已保留原值。"
              : "Enter one valid number. The previous value was kept."
            : zh
              ? "请先解决冲突并确认结果范围。"
              : "Resolve conflicts and confirm coverage first.",
        );
      }
      return success;
    },
    [zh, notify],
  );
  const undo = useCallback(
    (id: string) => {
      try {
        opts.current.w.patch(id, (d) => {
          if (!isV2(d) || !d.undoEntry) return d;
          const restored = restoreUndo(d, d.undoEntry);
          const doc = attachResult(d, restored);
          return { ...doc, undoEntry: undefined };
        });
        const t = opts.current.w.docsRef.current.find((d) => d.doc_id === id)?.template_id;
        if (t) opts.current.selectTemplate(t);
      } catch {
        notify(zh ? "文档已更改，无法撤销。" : "Document changed. Undo was skipped.");
      }
    },
    [notify, zh],
  );
  return {
    caps,
    sessionId,
    hydrated,
    problem,
    archives,
    legacyCopies,
    unsavedLegacy,
    saveAttempt: attempt,
    saving,
    retry,
    change,
    undo,
    db,
    erase,
    remember,
    writes,
    setProblem,
    claim,
    commitAtomic,
    unsaved,
  };
}
