import { ImportPrompt } from "./ImportPrompt";
import { Icon } from "./Icon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { documentFileUrl } from "../api";
import { IS_DEMO_MODE, resolveDemoPdfUrl } from "../config";
import { isFieldNeedsReview } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, SchemaField } from "../types";
import { PdfPage, type FieldBox } from "./PdfPage";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 3;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

export interface FocusRequest {
  docId: string;
  key: string;
  citationIndex: number;
  token: number;
  fromBbox: boolean;
}

interface Props {
  doc: DocState | null;
  schema: SchemaField[];
  sidebarCollapsed: boolean;
  onImport: () => void;
  onExpandSidebar: () => void;
  activeFieldKey: string | null;
  focusRequest: FocusRequest | null;
  onSelectField: (fieldKey: string, fromBbox: boolean) => void;
  demoPdfFiles?: Record<string, string>;
}

export function PdfPane({
  doc,
  schema,
  sidebarCollapsed,
  onImport,
  onExpandSidebar,
  activeFieldKey,
  focusRequest,
  onSelectField,
  demoPdfFiles,
}: Props) {
  const { t, warn } = useI18n();
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [pdfState, setPdfState] = useState<{ docId: string; proxy: PDFDocumentProxy } | null>(null);
  const [errorDocId, setErrorDocId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [autoFit, setAutoFit] = useState(true);
  const [focusOnly, setFocusOnly] = useState(false);
  const [blockMode, setBlockMode] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);

  const docId = doc?.doc_id ?? null;
  // 绑定 docId：切换文档的同一次渲染即同步屏蔽旧 PDFDocumentProxy，避免子组件用旧文档请求新页码
  const pdf = docId && pdfState?.docId === docId ? pdfState.proxy : null;
  const loadError = docId !== null && errorDocId === docId;
  const ready = doc !== null && doc.status !== "parsing" && doc.pages.length > 0;
  const pages = doc?.pages ?? [];

  const fitWidth = useCallback(() => {
    if (!root || pages.length === 0) return;
    const maxW = Math.max(...pages.map((p) => p.width));
    const style = getComputedStyle(root);
    const avail = root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (avail > 0) {
      const exact = Math.floor((avail / maxW) * 100) / 100;
      setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, exact)));
    }
  }, [root, pages]);

  // 加载 PDF 二进制流（离线 Demo 模式直接从 public/demo/ 载入）
  const demoFile = docId ? demoPdfFiles?.[docId] : undefined;
  useEffect(() => {
    setPdfState(null);
    setErrorDocId(null);
    setCurrentPage(1);
    if (!docId || !ready) return;
    const url = IS_DEMO_MODE && demoFile ? resolveDemoPdfUrl(demoFile) : documentFileUrl(docId);
    const task = pdfjs.getDocument({ url });
    let alive = true;
    task.promise
      .then((p) => {
        if (alive) setPdfState({ docId, proxy: p }); // 卸载时 task.destroy() 会一并释放文档
      })
      .catch(() => alive && setErrorDocId(docId));
    return () => {
      alive = false;
      void task.destroy();
    };
  }, [docId, ready, demoFile]);

  // 每份文档首次就绪时自动适应宽度
  const fittedFor = useRef<string | null>(null);
  useEffect(() => {
    if (ready && root && fittedFor.current !== docId) {
      fittedFor.current = docId;
      setAutoFit(true);
      fitWidth();
      root.scrollTop = 0;
    }
  }, [ready, root, docId, fitWidth]);

  // Follow panel resizing until the user chooses a manual zoom.
  useEffect(() => {
    if (!ready || !autoFit || !root) return;
    const resize = new ResizeObserver(fitWidth);
    resize.observe(root);
    return () => resize.disconnect();
  }, [ready, autoFit, root, fitWidth]);

  // 滚动同步当前页码
  useEffect(() => {
    if (!root) return;
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const els = root.querySelectorAll<HTMLElement>(".pdf-page-sizer");
        const probe = root.scrollTop + root.clientHeight * 0.3;
        let cur = 1;
        els.forEach((el) => {
          if (el.offsetTop <= probe) cur = Number(el.dataset.page);
        });
        if (els.length) setCurrentPage(cur);
      });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      root.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [root]);

  const jumpTo = (page: number) => {
    const total = pages.length;
    const target = Math.min(total, Math.max(1, page));
    root?.querySelector<HTMLElement>(`.pdf-page-sizer[data-page="${target}"]`)?.scrollIntoView({ block: "start" });
    setCurrentPage(target);
  };

  // 按页分组 Block 与字段框，避免每页重复遍历
  const blocksByPage = useMemo(() => {
    const m = new Map<number, DocState["blocks"]>();
    for (const b of doc?.blocks ?? []) {
      const arr = m.get(b.page);
      if (arr) arr.push(b);
      else m.set(b.page, [b]);
    }
    return m;
  }, [doc?.blocks]);

  const labelByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of schema) m.set(s.key, s.label);
    return m;
  }, [schema]);

  const boxesByPage = useMemo(() => {
    const m = new Map<number, FieldBox[]>();
    for (const [key, f] of Object.entries(doc?.fields ?? {})) {
      const count = f.citations.length;
      const label = labelByKey.get(key) ?? key;
      const warnFlag = isFieldNeedsReview(f);
      f.citations.forEach((c, idx) => {
        const box: FieldBox = {
          key,
          label,
          confidence: f.confidence,
          citation: c,
          warn: warnFlag,
          boxIndex: idx,
          boxCount: count,
        };
        const arr = m.get(c.page);
        if (arr) arr.push(box);
        else m.set(c.page, [box]);
      });
    }
    return m;
  }, [doc?.fields, labelByKey]);

  // 右侧 -> 左侧双向联动：跳到对应页并平滑居中高亮目标框
  useEffect(() => {
    if (!focusRequest || focusRequest.fromBbox || !root || !doc || focusRequest.docId !== doc.doc_id) return;
    const f = doc.fields[focusRequest.key];
    const cite = f?.citations[focusRequest.citationIndex] ?? f?.citations[0];
    if (!cite) return;

    const raf = requestAnimationFrame(() => {
      const exact = root.querySelector<HTMLElement>(
        `.bbox-rect[data-key="${CSS.escape(focusRequest.key)}"][data-box-index="${focusRequest.citationIndex}"]`,
      );
      const fallback =
        exact ??
        root.querySelector<HTMLElement>(`.bbox-rect[data-key="${CSS.escape(focusRequest.key)}"]`) ??
        root.querySelector<HTMLElement>(`.pdf-page-sizer[data-page="${cite.page}"]`);
      if (fallback) {
        setCurrentPage(cite.page);
        fallback.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center", inline: "center" });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [focusRequest, root, doc]);

  const total = pages.length;
  const noText = doc?.warnings.length ? doc.warnings : [];

  return (
    <section className="pdf-pane" aria-label={t("pdf.aria")}>
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group pdf-toolbar-left">
          {sidebarCollapsed && (
            <button className="icon-btn" onClick={onExpandSidebar} title={t("side.expand")} aria-label={t("side.expand")}>
              <Icon name="sidebar" size={18} />
            </button>
          )}
          <Icon name="file" size={17} />
          {!doc && <span className="pane-title">{t("pdf.title")}</span>}
          {doc && (
            <div className="filename pdf-filename" title={doc.filename}>
              <span>{doc.filename}</span>
            </div>
          )}
          <select
            className="select-control select-compact engine-select"
            aria-label={t("engine.aria")}
            title={t("engine.docling.title")}
            value="pymupdf"
            onChange={() => undefined}
          >
            <option value="pymupdf">{t("engine.pymupdf")}</option>
            <option value="docling" disabled>
              {t("engine.docling")}
            </option>
          </select>
          {doc && ready && <span className="pill pill-info">{t("side.pages", { n: doc.page_count })}</span>}
        </div>

        {doc && <div className="pdf-toolbar-group pdf-toolbar-right">
          <div className="pdf-toolbar-cluster">
            <button className="icon-btn" disabled={!ready || currentPage <= 1} onClick={() => jumpTo(currentPage - 1)} title={t("pdf.prev")} aria-label={t("pdf.prev")}>
              <Icon name="prev" />
            </button>
            <span className="page-indicator">
              {ready ? currentPage : 0}/{total}
            </span>
            <button className="icon-btn" disabled={!ready || currentPage >= total} onClick={() => jumpTo(currentPage + 1)} title={t("pdf.next")} aria-label={t("pdf.next")}>
              <Icon name="next" />
            </button>
          </div>

          <div className="divider-v" style={{ height: 16 }} />

          <div className="pdf-toolbar-cluster">
            <button className={`btn btn-sm btn-toggle${focusOnly ? " active" : ""}`} aria-pressed={focusOnly} onClick={() => setFocusOnly((v) => !v)} aria-label={t("pdf.focusOnly")} title={t("pdf.focusOnly.title")}>
              <Icon name="focus" /><span>{t("pdf.focusOnly")}</span>
            </button>
            <button className={`btn btn-sm btn-toggle-violet${blockMode ? " active" : ""}`} aria-pressed={blockMode} onClick={() => setBlockMode((v) => !v)} aria-label={t("pdf.blockMode")} title={t("pdf.blockMode.title")}>
              <Icon name="blocks" /><span>{t("pdf.blockMode")}</span>
            </button>
          </div>

          <div className="divider-v" style={{ height: 16 }} />

          <div className="pdf-toolbar-cluster">
            <button className="icon-btn" disabled={!ready} onClick={() => { setAutoFit(false); setZoom((z) => clampZoom(z - 0.1)); }} title={t("pdf.zoomOut")} aria-label={t("pdf.zoomOut")}>
              <Icon name="minus" />
            </button>
            <span className="page-indicator" style={{ minWidth: 40 }}>
              {Math.round(zoom * 100)}%
            </span>
            <button className="icon-btn" disabled={!ready} onClick={() => { setAutoFit(false); setZoom((z) => clampZoom(z + 0.1)); }} title={t("pdf.zoomIn")} aria-label={t("pdf.zoomIn")}>
              <Icon name="add" />
            </button>
            <button className="btn btn-sm" disabled={!ready} onClick={() => { setAutoFit(true); fitWidth(); }} aria-label={t("pdf.fitWidth")} title={t("pdf.fitWidth.title")}>
              <Icon name="fit" /><span>{t("pdf.fitWidth")}</span>
            </button>
          </div>
        </div>}
      </div>

      {noText.length > 0 && (
        <div className="warn-strip" role="status">
          {noText.map((w, i) => (
            <div key={`${w.code}-${i}`}>⚠ {warn(w)}</div>
          ))}
        </div>
      )}

      <div ref={setRoot} className="pdf-viewport">
        {!doc && <ImportPrompt onImport={onImport} />}
        {doc?.status === "parsing" && <div className="pdf-empty">{t("pdf.parsingWait")}</div>}
        {doc?.status === "error" && !ready && <div className="pdf-empty pdf-empty-error">{t("pdf.loadFailed")}</div>}
        {loadError && <div className="pdf-empty pdf-empty-error">{t("pdf.loadFailed")}</div>}
        {ready &&
          !loadError &&
          pages.map((p) => (
            <PdfPage
              key={`${docId}-${p.page}`}
              pdf={pdf}
              pageNumber={p.page}
              width={p.width}
              height={p.height}
              zoom={zoom}
              scrollRoot={root}
              blocks={blocksByPage.get(p.page) ?? []}
              showBlocks={blockMode}
              fieldBoxes={boxesByPage.get(p.page) ?? []}
              activeFieldKey={activeFieldKey}
              focusOnly={focusOnly}
              pageLabel={`${p.page} / ${total}`}
              onSelectField={onSelectField}
            />
          ))}
      </div>
    </section>
  );
}
