import type { ReactNode, Ref } from "react";
import type { SelectionTool } from "../useSelection";
import { ColumnLines } from "./ColumnLines";
import { SelectionLayer } from "./SelectionLayer";

type Props = {
  sizer: Ref<HTMLDivElement>;
  children: ReactNode;
  tool: SelectionTool;
  page: number;
  label: string;
  focusOnly: boolean;
  width: number;
  height: number;
};

/** A single normalized coordinate space for the raster, pdf.js and all evidence overlays. */
export function PageSurface({ sizer, children, tool, page, label, focusOnly, width, height }: Props) {
  const angle = tool.view.angles[page] ?? 0;
  const swap = angle % 180 !== 0;
  return (
    <div
      ref={sizer}
      className="pdf-page-sizer"
      data-page={page}
      style={{ width: swap ? height : width, height: swap ? width : height }}
    >
      <span className="pdf-page-label">{label}</span>
      <div className="paper-frame">
        <div
          className={"pdf-paper-real" + (focusOnly ? " focus-only" : "")}
          style={{
            width,
            height,
            position: "absolute",
            left: "50%",
            top: "50%",
            transform: "translate(-50%, -50%) rotate(" + angle + "deg)",
          }}
        >
          {children}
          {tool.session?.grid?.page === page && <ColumnLines tool={tool} angle={angle} />}
        </div>
        {tool.session && !tool.session.grid && <SelectionLayer page={page} angle={angle} tool={tool} />}
      </div>
    </div>
  );
}
