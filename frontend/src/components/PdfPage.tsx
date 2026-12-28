import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { PageSurface } from "./PageSurface";
import { boxStyle, pdfPixels } from "../pageGeometry";
import type { SelectionTool } from "../useSelection";
import { ImagePage, type ImageSource } from "./ImagePage";
import { ModalDialog } from "./ModalDialog";
import { fromClient } from "../selection";
import { hitSources } from "../review";
import { formatBBox } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { Block, Citation } from "../types";

export interface FieldBox {
  key: string;
  label: string;
  confidence: number | null;
  diagnostic?: boolean;
  scoreType?: "OCR" | "model";
  row_id: string | null;
  original?: boolean;
  citation: Citation;
  warn: boolean;
  boxIndex: number;
  boxCount: number;
}

interface Props {
  tool: SelectionTool;
  activeRowId: string | null;
  image?: ImageSource;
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
  onSelectField: (
    fieldKey: string,
    fromBbox: boolean,
    row_id: string | null,
    index: number,
    original?: boolean,
  ) => void;
}

function isCancel(e: unknown): boolean {
  return (
    typeof e === "object" && e !== null && (e as { name?: string }).name === "RenderingCancelledException"
  );
}

export function PdfPage({
  tool,
  activeRowId,
  image,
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
  const { t, lang } = useI18n();
  const [choice, setChoice] = useState<FieldBox[]>([]);
  const selected = (fb: FieldBox) => {
    setChoice([]);
    onSelectField(fb.key, true, fb.row_id, fb.boxIndex, fb.original);
  };
  function clickSource(e: React.MouseEvent<HTMLDivElement>, fb: FieldBox) {
    e.stopPropagation();
    if (!e.detail || focusOnly) return selected(fb);
    const r = e.currentTarget.parentElement!.getBoundingClientRect();
    const hits = hitSources(
      fieldBoxes,
      fromClient(r, tool.view.angles[pageNumber] ?? 0, e.clientX, e.clientY),
    );
    if (hits.length > 1) setChoice(hits);
    else selected(fb);
  }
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
        const backing = pdfPixels(viewport.width, viewport.height, window.devicePixelRatio);
        // 先离屏渲染再换屏，避免缩放重绘时闪白
        const off = document.createElement("canvas");
        off.width = backing.width;
        off.height = backing.height;
        const ctx = off.getContext("2d");
        if (!ctx) return;
        task = page.render({
          canvas: off,
          canvasContext: ctx,
          viewport,
          transform: backing.transform,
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
    <PageSurface
      sizer={sizerRef}
      tool={tool}
      page={pageNumber}
      width={width * zoom}
      height={height * zoom}
      label={pageLabel}
      focusOnly={focusOnly}
    >
      {image ? (
        <ImagePage image={image} root={scrollRoot} />
      ) : (
        <canvas ref={canvasRef} className="pdf-canvas" />
      )}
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
          const isActive = fb.key === activeFieldKey && activeRowId === fb.row_id;
          const [left, top, right] = fb.citation.bbox;
          const alignRight = left > 0.5;
          const flipBottom = top * height * zoom < 30;
          const suffix = fb.boxCount > 1 ? ` (${fb.boxIndex + 1}/${fb.boxCount})` : "";
          const pct =
            fb.confidence == null
              ? null
              : fb.confidence < 1 && fb.confidence > 0.999
                ? "99.9+"
                : Number((fb.confidence * 100).toFixed(1));
          const hidden = (!!tool.session && !tool.session.preview) || (focusOnly && !isActive);
          return (
            <div
              key={`${fb.key}-${fb.citation.block_id}-${i}`}
              role="button"
              tabIndex={hidden ? -1 : 0}
              aria-hidden={hidden}
              data-row={fb.row_id ?? ""}
              data-original={!!fb.original}
              data-key={fb.key}
              data-box-index={fb.boxIndex}
              className={`bbox-rect${fb.diagnostic ? " diagnostic" : ""}${isActive ? " active" : ""}${fb.warn ? " warn-box" : ""}${flipBottom ? " tag-bottom" : ""}`}
              style={boxStyle(fb.citation.bbox)}
              title={t("pdf.boxClickTitle", { label: fb.label, coords: formatBBox(fb.citation.bbox) })}
              onClick={(e) => clickSource(e, fb)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectField(fb.key, true, fb.row_id, fb.boxIndex, fb.original);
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
                <span>
                  {fb.label}
                  {suffix}
                </span>
                {pct != null
                  ? " · " +
                    (fb.scoreType === "model"
                      ? lang === "zh"
                        ? "模型 "
                        : "Model "
                      : fb.scoreType === "OCR"
                        ? "OCR "
                        : "") +
                    pct +
                    "%"
                  : ""}
              </span>
            </div>
          );
        })}
      </div>
      {choice.length > 0 && (
        <ModalDialog
          open
          title={lang === "zh" ? "选择对应的单元格" : "Choose the matching cell"}
          onClose={() => setChoice([])}
          width="430px"
        >
          <div className="source-choices">
            {choice.map((fb, i) => (
              <button className="btn" key={i} onClick={() => selected(fb)}>
                {fb.label} · P{fb.citation.page}
              </button>
            ))}
          </div>
        </ModalDialog>
      )}
    </PageSurface>
  );
}
