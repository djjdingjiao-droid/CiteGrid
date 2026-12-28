import { useRef, useState } from "react";
import { fromClient } from "../selection";
import { moveLine } from "../tableDraft";
import type { SelectionTool } from "../useSelection";

export function ColumnLines({ tool, angle }: { tool: SelectionTool; angle: number }) {
  const frame = useRef<HTMLDivElement>(null);
  const state = tool.session!,
    base = state.grid!;
  const [dragged, setDragged] = useState<typeof base>();
  const grid = dragged ?? base;
  const [l, t, r, b] = grid.box;
  const zh = grid.lang === "zh";
  const drag = useRef<{ pointer: number; offset: number } | null>(null);
  function getX(e: React.PointerEvent) {
    return fromClient(frame.current!.getBoundingClientRect(), angle, e.clientX, e.clientY)[0];
  }
  function change(e: React.PointerEvent<HTMLButtonElement>, i: number, end = false) {
    const d = drag.current;
    if (d?.pointer !== e.pointerId) return;
    const next = moveLine(base, i, getX(e) - d.offset);
    if (!end) {
      setDragged(next);
      return;
    }
    drag.current = null;
    setDragged(undefined);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    tool.setGrid(next);
  }
  function abort(e: React.PointerEvent) {
    if (drag.current?.pointer !== e.pointerId) return;
    drag.current = null;
    setDragged(undefined);
  }
  const vertical = angle % 180 !== 0;
  return (
    <div className="column-lines" ref={frame}>
      <div
        className="table-bounds"
        style={{
          left: l * 100 + "%",
          top: t * 100 + "%",
          width: (r - l) * 100 + "%",
          height: (b - t) * 100 + "%",
        }}
      />
      {grid.columns.map((col, i) => (
        <div key={col.key}>
          {!col.include && (
            <div
              className="column-muted"
              style={{
                left: col.left * 100 + "%",
                top: t * 100 + "%",
                width: (col.right - col.left) * 100 + "%",
                height: (b - t) * 100 + "%",
              }}
            />
          )}
          {i + 1 < grid.columns.length && (
            <button
              type="button"
              className="column-divider"
              aria-label={
                (zh ? "调整列线 " : "Adjust divider ") + (i + 1) + " · " + Math.round(col.right * grid.width)
              }
              style={{
                left: col.right * 100 + "%",
                top: t * 100 + "%",
                height: (b - t) * 100 + "%",
                cursor: vertical ? "row-resize" : "col-resize",
              }}
              disabled={state.locked}
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.focus({ preventScroll: true });
                drag.current = { pointer: e.pointerId, offset: getX(e) - col.right };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => change(e, i)}
              onPointerUp={(e) => change(e, i, true)}
              onLostPointerCapture={abort}
              onPointerCancel={abort}
              onKeyDown={(e) => {
                const dir = (vertical ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"]).indexOf(
                  e.key,
                );
                if (dir < 0) return;
                e.preventDefault();
                e.stopPropagation();
                const sign = (dir ? 1 : -1) * (angle >= 180 ? -1 : 1);
                tool.setGrid(moveLine(grid, i, col.right + (sign * (e.shiftKey ? 10 : 1)) / grid.width));
              }}
            >
              <span style={{ transform: "rotate(" + -angle + "deg)" }}>{i + 1}</span>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
