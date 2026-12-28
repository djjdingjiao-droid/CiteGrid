import { useCallback, useEffect, useRef, useState } from "react";
import { isV2 } from "./resultReducer";
import { advancePick, canPickPage, bounds, capture, type SelectionDraft } from "./selection";
import type { Grid } from "./tableDraft";
import type { BBox, DocState } from "./types";
import type { ResultDoc, Snapshot, Target } from "./typesV2";

type Session = {
  doc_id: string;
  page: number;
  target: Target | null;
  pick?: SelectionDraft;
  browsing?: boolean;
  grid?: Grid;
  locked?: boolean;
  preview?: Snapshot;
};
type View = { id: string; page: number; angles: Record<number, number> };
const initial = (id: string): View => ({ id, page: 1, angles: {} });
export function useSelection(doc: DocState | null, enabled: boolean) {
  const id = doc?.doc_id ?? "";
  const [display, setDisplay] = useState<View>(initial(id));
  const [editor, setEditor] = useState<Session | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const origin = useRef<Target | null>(null);
  const mounted = useRef(id);
  mounted.current = id;
  const view = display.id === id ? display : initial(id);
  const available = enabled && isV2(doc) && doc.pages.length > 0;
  const session = available && editor?.doc_id === id ? editor : null;
  const ready = !!(available && canPickPage(doc, view.page));
  const prior = useRef(doc);
  useEffect(() => {
    const old = prior.current;
    prior.current = doc;
    if (!isV2(old) || !isV2(doc) || !old.active_job_id || !editor?.pick) return;
    const pick = advancePick(editor.pick, old, doc);
    if (pick !== editor.pick) setEditor((e) => (e === editor ? { ...editor, pick } : e));
  }, [doc, editor]);
  useEffect(() => {
    setEditor(null);
    setDisplay(initial(id));
  }, [id]);

  const pageChanged = useCallback(
    (page: number) =>
      setDisplay((prev) =>
        prev.id === id && prev.page === page ? prev : { ...(prev.id === id ? prev : initial(id)), page },
      ),
    [id],
  );
  function rotate(page: number) {
    setDisplay({ ...view, angles: { ...view.angles, [page]: ((view.angles[page] ?? 0) + 90) % 360 } });
  }
  function open(target: Target | null = null, page = view.page) {
    if (!ready) return;
    const active = document.activeElement;
    trigger.current =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : null;
    origin.current = target;
    setEditor({ doc_id: id, page, target });
  }
  const finish = useCallback(
    (destination?: Target | null) => {
      setEditor(null);
      const el = trigger.current;
      const field = destination === undefined ? origin.current : destination;
      requestAnimationFrame(() => {
        if (mounted.current !== id || document.querySelector("dialog[open], .region-editor")) return;
        // The data pane is remounted after a pick. Restore the same logical cell
        // when its original button has gone away or Safari didn't focus it.
        const cell =
          field &&
          document.querySelector<HTMLElement>(
            '.record-cell[data-doc="' +
              CSS.escape(id) +
              '"][data-row="' +
              CSS.escape(field.row_id ?? "") +
              '"][data-field="' +
              CSS.escape(field.key) +
              '"] input' +
              (field.row_id ? "" : ', .field-card[data-key="' + CSS.escape(field.key) + '"] .field-input'),
          );
        const target =
          destination === undefined && el?.isConnected
            ? el
            : (cell ?? document.querySelector<HTMLElement>(".selection-toggle"));
        target?.focus({ preventScroll: true });
        if (target && target === cell) target.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    },
    [id],
  );
  const close = useCallback(() => finish(), [finish]);
  useEffect(() => {
    if (!session) return;
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [session, close]);
  function draw(page: number, box: BBox, ids?: string[]) {
    if (session && isV2(doc) && canPickPage(doc, page))
      setEditor({
        ...session,
        page,
        grid: undefined,
        locked: false,
        preview: undefined,
        pick: capture(doc, page, box, ids),
      });
  }
  function choose(page: number, ids: string[]) {
    if (!session || !doc) return;
    const blocks = doc.blocks.filter((b) => b.page === page && ids.includes(b.block_id));
    if (!blocks.length)
      setEditor({ ...session, page, grid: undefined, locked: false, preview: undefined, pick: undefined });
    else draw(page, bounds(blocks.map((b) => b.bbox)), ids);
  }
  const accepted = useCallback((d: ResultDoc, oldRevision: number, page: number, box: BBox) => {
    setEditor((e) => {
      const p = e?.pick;
      if (
        !e ||
        !p ||
        p.doc_id !== d.doc_id ||
        p.page !== page ||
        p.result_revision !== oldRevision ||
        d.result_revision !== oldRevision + 1 ||
        p.base_revision !== d.base_revision - 1 ||
        box.some((x, i) => x !== p.box[i])
      )
        return e;
      return { ...e, pick: capture(d, page, box) };
    });
  }, []);
  return {
    available,
    ready,
    session,
    view,
    open,
    close,
    finish,
    draw,
    choose,
    accepted,
    pageChanged,
    rotate,
    setGrid: (grid: Grid | undefined, locked = false, preview?: Snapshot) =>
      setEditor((e) =>
        e && session?.pick === e.pick ? { ...e, grid, locked, preview, browsing: false } : e,
      ),
    toggleBrowse: () => setEditor((e) => (e ? { ...e, browsing: !e.browsing } : null)),
  };
}
export type SelectionTool = ReturnType<typeof useSelection>;
