import { useRef, useState, type PointerEvent } from "react";
import {
  editRect,
  fromClient,
  mid,
  rectangle,
  rotatePoint,
  type Edge,
  type Handle,
  type Point,
} from "../selection";
import { boxStyle, screenBox } from "../pageGeometry";
import { useI18n } from "../i18n";
import type { BBox } from "../types";
import type { SelectionTool } from "../useSelection";

const handles: Edge[] = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];
type Drag = { id: number; start: Point; box?: BBox; handle?: Handle };
export function SelectionLayer({ tool, page, angle }: { tool: SelectionTool; page: number; angle: number }) {
  const zh = useI18n().lang === "zh";
  const drag = useRef<Drag | null>(null);
  const [drawing, setDrawing] = useState<BBox>();
  const state = tool.session;
  const pick = state?.page === page ? state.pick : undefined;
  const box = drawing ?? pick?.box;
  const screen = box && screenBox(box, angle);
  if (!state) return null;
  const point = (e: PointerEvent<HTMLDivElement>) =>
    fromClient(e.currentTarget.getBoundingClientRect(), angle, e.clientX, e.clientY);
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || drag.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const handle = (e.target as HTMLElement).closest<HTMLElement>("[data-handle]")?.dataset.handle as
      | Handle
      | undefined;
    drag.current = { id: e.pointerId, start: point(e), box: pick?.box, handle };
  }
  function change(e: PointerEvent<HTMLDivElement>, end = false) {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const pos = point(e);
    const current =
      d.handle && d.box
        ? editRect(d.box, d.handle, [pos[0] - d.start[0], pos[1] - d.start[1]])
        : rectangle(d.start, pos);
    if (!end) {
      setDrawing(current);
      return;
    }
    drag.current = null;
    setDrawing(undefined);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const s = screenBox(current, angle),
      r = e.currentTarget.getBoundingClientRect();
    if ((s[2] - s[0]) * r.width >= 4 && (s[3] - s[1]) * r.height >= 4) tool.draw(page, current);
  }
  function abort(e: PointerEvent) {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDrawing(undefined);
    tool.close();
  }
  return (
    <div
      className={"selection-layer" + (state.browsing ? " browsing" : "")}
      onPointerDown={begin}
      onPointerMove={change}
      onPointerUp={(e) => change(e, true)}
      onPointerCancel={abort}
      onLostPointerCapture={abort}
    >
      {box && screen && (
        <div
          className="selection-rect"
          data-handle="move"
          style={boxStyle(screen)}
          role="group"
          tabIndex={state.browsing ? -1 : 0}
          aria-label={
            zh
              ? "选区，用方向键移动，按住 Shift 调整大小"
              : "Selection. Arrows move, Shift and arrows resize."
          }
          onKeyDown={(e) => {
            if (!e.key.startsWith("Arrow") || !pick) return;
            e.preventDefault();
            const r = e.currentTarget.parentElement!.getBoundingClientRect();
            const here = mid(box),
              [x, y] = rotatePoint(here, angle);
            const [u, v] = rotatePoint(
              [
                x + (e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0) / r.width,
                y + (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0) / r.height,
              ],
              -angle,
            );
            const next = editRect(box, e.shiftKey ? handles[(11 - angle / 45) % 8] : "move", [
              u - here[0],
              v - here[1],
            ]);
            if (next[0] < next[2] && next[1] < next[3]) tool.draw(page, next);
          }}
        >
          {handles.map((dir, i) => (
            <span
              key={dir}
              data-handle={handles[(i + 8 - angle / 45) % 8]}
              className={"selection-handle h-" + dir}
              style={{ cursor: dir + "-resize" }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
