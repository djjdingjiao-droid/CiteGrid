import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { formatBBox } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { Block, Citation } from "../types";

export interface FieldBox {
  key: string;
  label: string;
  confidence: number;
  citation: Citation;
  warn: boolean;
  boxIndex: number;
  boxCount: number;
}

interface Props {
  pdf: PDFDocumentProxy | null;
  pageNumber: number; // 1-based
  /** 后端 pages[].width/height（page.rect 旋转后可视尺寸，pt） */
  width: number;
  height: number;
  zoom: number;
  scrollRoot: HTMLElement | null;
  blocks: Block[];
  showBlocks: boolean;
  fieldBoxes: FieldBox[];
  activeFieldKey: string | null;
  focusOnly: boolean;
  pageLabel: string;
  onSelectField: (fieldKey: string, fromBbox: boolean) => void;
}

/** 归一化 bbox → 百分比定位（left = x0*100% …，契约 §4.5-1）。 */
function boxStyle(b: [number, number, number, number]): React.CSSProperties {
  return {
    left: `${b[0] * 100}%`,
    top: `${b[1] * 100}%`,
    width: `${(b[2] - b[0]) * 100}%`,
    height: `${(b[3] - b[1]) * 100}%`,
  };
}

function isCancel(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { name?: string }).name === "RenderingCancelledException";
}

export function PdfPage({
  pdf,
  pageNumber,
  width,
  height,
  zoom,
  scrollRoot,
  blocks,
  showBlocks,
  fieldBoxes,
  activeFieldKey,
  focusOnly,
  pageLabel,
  onSelectField,
}: Props) {
  const { t } = useI18n();
  const sizerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(pageNumber <= 2);

  // 仅渲染视口附近页面，远离时释放画布内存（Windowing）
  useEffect(() => {
    const el = sizerRef.current;
    if (!el || !scrollRoot) return;
    const io = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), {
      root: scrollRoot,
      rootMargin: "900px 0px",
    });
    io.observe(el);
    return () => io.disconnect();
  }, [scrollRoot]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!pdf || !near || pageNumber < 1 || pageNumber > pdf.numPages) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    void (async () => {
      try {
        const page = await pdf.getPage(pageNumber);
        if (cancelled) return;
        // 默认 getViewport 已计入 CropBox 起点与页面旋转，与 PyMuPDF page.rect 坐标系一致
        const viewport = page.getViewport({ scale: zoom });
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        // 先离屏渲染再换屏，避免缩放重绘时闪白
        const off = document.createElement("canvas");
        off.width = Math.floor(viewport.width * dpr);
        off.height = Math.floor(viewport.height * dpr);
        const ctx = off.getContext("2d");
        if (!ctx) return;
        task = page.render({
          canvas: off,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        await task.promise;
        if (cancelled) return;
        canvas.width = off.width;
        canvas.height = off.height;
        canvas.getContext("2d")?.drawImage(off, 0, 0);
      } catch (e) {
        if (!cancelled && !isCancel(e)) console.error("pdf page render failed", e);
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageNumber, zoom, near]);

  return (
    <div
      ref={sizerRef}
      className="pdf-page-sizer"
      data-page={pageNumber}
      style={{ width: width * zoom, height: height * zoom }}
    >
      <span className="pdf-page-label">{pageLabel}</span>
      <div className={`pdf-paper-real${focusOnly ? " focus-only" : ""}`}>
        <canvas ref={canvasRef} className="pdf-canvas" />
        {showBlocks && (
          <div className="block-layer">
            {blocks.map((b) => (
              <div key={b.block_id} className="raw-block" style={boxStyle(b.bbox)} title={b.text}>
                <span className="raw-block-id">{b.block_id}</span>
              </div>
            ))}
          </div>
        )}
        <div className="bbox-layer">
          {fieldBoxes.map((fb, i) => {
            const isActive = fb.key === activeFieldKey;
            const [left, top, right] = fb.citation.bbox;
            const alignRight = left > 0.5;
            const flipBottom = top * height * zoom < 30;
            const suffix = fb.boxCount > 1 ? ` (${fb.boxIndex + 1}/${fb.boxCount})` : "";
            const pct = Math.round(fb.confidence * 100);
            return (
              <div
                key={`${fb.key}-${fb.citation.block_id}-${i}`}
                role="button"
                tabIndex={focusOnly && !isActive ? -1 : 0}
                aria-hidden={focusOnly && !isActive}
                data-key={fb.key}
                data-box-index={fb.boxIndex}
                className={`bbox-rect${isActive ? " active" : ""}${fb.warn ? " warn-box" : ""}${flipBottom ? " tag-bottom" : ""}`}
                style={boxStyle(fb.citation.bbox)}
                title={t("pdf.boxClickTitle", { label: fb.label, coords: formatBBox(fb.citation.bbox) })}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectField(fb.key, true);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelectField(fb.key, true);
                  }
                }}
              >
                <span
                  className="bbox-tag"
                  style={{
                    maxWidth: Math.min(width * zoom * (alignRight ? right : 1 - left), 260),
                    ...(alignRight ? { left: "auto", right: -2 } : {}),
                  }}
                >
                  <span>{fb.label}{suffix}</span> · {pct}%
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
