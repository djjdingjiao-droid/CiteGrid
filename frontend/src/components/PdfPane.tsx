import type { SelectionTool } from "../useSelection";
import { isV2 } from "../resultReducer";
import type { RecognitionJobs } from "../useRecognitionJobs";
import { ReadTools } from "./ImportTools";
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

const MIN_ZOOM = 0.025;
const MAX_ZOOM = 3;
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100));

export interface FocusRequest {
  docId: string;
  key: string;
  row_id: string | null;
  original?: boolean;
  citationIndex: number;
  token: number;
  fromBbox: boolean;
}

interface Props {
  tool: SelectionTool;
  jobs?: RecognitionJobs;
  doc: DocState | null;
  schema: SchemaField[];
  sidebarCollapsed: boolean;
  onImport: () => void;
  onExpandSidebar: () => void;
  activeFieldKey: string | null;
  focusRequest: FocusRequest | null;
  onSelectField: (
    fieldKey: string,
    fromBbox: boolean,
    row_id: string | null,
    index: number,
    original?: boolean,
  ) => void;
  demoPdfFiles?: Record<string, string>;
}

export function PdfPane({
  tool,
  jobs,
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
  const { t, warn, lang } = useI18n();
  const zh = lang === "zh";
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [pdfState, setPdfState] = useState<{ docId: string; proxy: PDFDocumentProxy } | null>(null);
  const [errorDocId, setErrorDocId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [autoFit, setAutoFit] = useState(true);
  const [focusOnly, setFocusOnly] = useState(false);
  const [blockMode, setBlockMode] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);

  const docId = doc?.doc_id ?? null;
  const kind = doc?.kind;
  const image = kind === "image" || kind === "image_set";
  // 绑定 docId：切换文档的同一次渲染即同步屏蔽旧 PDFDocumentProxy，避免子组件用旧文档请求新页码
  const pdf = docId && pdfState?.docId === docId ? pdfState.proxy : null;
  const loadError = docId !== null && errorDocId === docId;
  const ready = doc !== null && doc.status !== "parsing" && doc.pages.length > 0;
  const pages = doc?.pages ?? [];
  const { angles } = tool.view;
  const activeRow = focusRequest?.docId === docId ? focusRequest.row_id : null;
  const focusKey =
    focusRequest?.docId === docId && isV2(doc) && doc.structure !== "single"
      ? focusRequest.key
      : activeFieldKey;
  const currentAngle = angles[currentPage] ?? 0;
  useEffect(() => {
    tool.pageChanged(currentPage);
  }, [currentPage, tool.pageChanged]);

  const fitWidth = useCallback(() => {
    if (!root || pages.length === 0) return;
    const maxW = Math.max(...pages.map((p) => (angles[p.page] % 180 === 90 ? p.height : p.width)));
    const style = getComputedStyle(root);
    const avail = root.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (avail > 0) {
      const exact = Math.floor((avail / maxW) * 100) / 100;
      setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, exact)));
    }
  }, [root, pages, angles]);

  // 加载 PDF 二进制流（离线 Demo 模式直接从 public/demo/ 载入）
  const demoFile = docId ? demoPdfFiles?.[docId] : undefined;
  useEffect(() => {
    setPdfState(null);
    setErrorDocId(null);
    setCurrentPage(1);
    if (!docId || !ready || image) return;
    if (IS_DEMO_MODE && !demoFile) {
      setErrorDocId(docId);
      return;
    }
    const url =
      IS_DEMO_MODE && demoFile
        ? resolveDemoPdfUrl(demoFile)
        : kind
          ? "/api/v2/documents/" + encodeURIComponent(docId) + "/file"
          : documentFileUrl(docId);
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
  }, [docId, ready, demoFile, image, kind]);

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
        const probe = root.getBoundingClientRect().top + root.clientHeight * 0.3;
        let cur = 1;
        els.forEach((el) => {
          if (el.getBoundingClientRect().top <= probe) cur = Number(el.dataset.page);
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
    root
      ?.querySelector<HTMLElement>(`.pdf-page-sizer[data-page="${target}"]`)
      ?.scrollIntoView({ block: "start" });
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

  const boxesByPage = useMemo(() => {
    const m = new Map<number, FieldBox[]>();
    if (!doc) return m;
    const labels = new Map(schema.map((f) => [f.key, f.label]));
    for (const f of doc.template_snapshot?.row_schema ?? [])
      labels.set(f.key, !zh && f.label_en ? f.label_en : f.label);
    function collect(fields: DocState["fields"], row_id: string | null, order?: number) {
      for (const [key, f] of Object.entries(fields)) {
        const original = !!(
          focusRequest?.original &&
          focusRequest.docId === docId &&
          focusRequest.key === key &&
          focusRequest.row_id === row_id &&
          f.original_citations?.length
        );
        const refs = original ? f.original_citations! : f.citations;
        const prefix = original ? (zh ? "原提取依据 · " : "Original · ") : "";
        refs.forEach((c, idx) => {
          const revision = doc?.text_revision_by_page?.[c.page];
          if (!original && c.text_revision != null && revision != null && c.text_revision !== revision)
            return;
          const box: FieldBox = {
            key,
            row_id,
            original,
            label: prefix + (order != null ? "#" + order + " · " : "") + (labels.get(key) ?? key),
            scoreType: f.origin ? (f.ocr_confidence != null ? "OCR" : "model") : undefined,
            confidence: original
              ? null
              : (f.ocr_confidence ?? f.model_confidence ?? (f.origin ? null : f.confidence)),
            citation: c,
            warn: isFieldNeedsReview(f),
            boxIndex: idx,
            boxCount: refs.length,
          };
          const arr = m.get(c.page);
          if (arr) arr.push(box);
          else m.set(c.page, [box]);
        });
      }
    }
    collect(doc.fields, null);
    for (const row of doc.rows ?? []) collect(row.fields, row.row_id, row.order);
    for (const issue of doc.issues ?? []) {
      if (issue.resolution || issue.severity !== "block" || !issue.page || !issue.bbox) continue;
      const row = issue.row_id ? doc.rows?.find((r) => r.row_id === issue.row_id) : null;
      const key = issue.key ?? (row ? doc.template_snapshot?.row_schema[0]?.key : undefined);
      if (!key) continue;
      const arr = m.get(issue.page) ?? [];
      arr.push({
        key,
        row_id: issue.row_id ?? null,
        label:
          (row ? "#" + row.order + " · " : "") + (labels.get(key) ?? key) + (zh ? " · 待处理" : " · Check"),
        warn: true,
        diagnostic: true,
        confidence: null,
        boxIndex: 0,
        boxCount: 1,
        citation: { bbox: issue.bbox, page: issue.page, block_id: null },
      });
      m.set(issue.page, arr);
    }
    return m;
  }, [doc, docId, schema, zh, focusRequest]);

  // Only a new focus request can scroll. Editing a value must not pull the viewport back.
  const lastToken = useRef(0);
  useEffect(() => {
    if (
      !focusRequest ||
      focusRequest.fromBbox ||
      !root ||
      !doc ||
      focusRequest.docId !== doc.doc_id ||
      focusRequest.token === lastToken.current ||
      (tool.session && !tool.session.preview)
    )
      return;
    const { key, row_id, citationIndex, token } = focusRequest;
    const selector =
      '.bbox-rect[data-key="' + CSS.escape(key) + '"][data-row="' + CSS.escape(row_id ?? "") + '"]';
    const raf = requestAnimationFrame(() => {
      const el =
        root.querySelector<HTMLElement>(selector + '[data-box-index="' + citationIndex + '"]') ??
        root.querySelector<HTMLElement>(selector);
      if (!el) return;
      lastToken.current = token;
      const number = Number(el.closest<HTMLElement>(".pdf-page-sizer")?.dataset.page);
      if (number) setCurrentPage(number);
      el.scrollIntoView({
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        block: "center",
        inline: "center",
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [focusRequest, root, doc, tool.session]);

  const total = pages.length;
  const noText =
    doc?.warnings.filter((w) => !w.pages?.length || w.pages.includes(currentPage)).slice(0, 3) ?? [];

  return (
    <section className="pdf-pane" aria-label={t("pdf.aria")}>
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group pdf-toolbar-left">
          {sidebarCollapsed && (
            <button
              className="icon-btn"
              onClick={onExpandSidebar}
              title={t("side.expand")}
              aria-label={t("side.expand")}
            >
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
          {IS_DEMO_MODE ? (
            image && <span className="pill pill-muted">{zh ? "预置截图" : "Sample image"}</span>
          ) : jobs?.enabled && doc?.kind && isV2(doc) ? (
            <ReadTools
              jobs={jobs}
              doc={doc}
              rotation={currentAngle}
              page={Math.min(currentPage, doc.page_count)}
            />
          ) : jobs?.enabled ? null : (
            doc && (
              <span className="pill pill-muted" title={t("engine.aria")}>
                {t("engine.pymupdf")}
              </span>
            )
          )}
          {tool.available && (
            <button
              type="button"
              disabled={!tool.ready}
              aria-pressed={!!tool.session}
              className={"btn btn-sm selection-toggle" + (tool.session ? " active" : "")}
              onClick={() => {
                if (tool.session) tool.close();
                else
                  tool.open(
                    focusKey && (doc?.fields[focusKey] || activeRow)
                      ? { key: focusKey, row_id: activeRow }
                      : null,
                    currentPage,
                  );
              }}
            >
              <Icon name="select" />
              {tool.session ? (zh ? "退出框选" : "Exit selection") : zh ? "框选" : "Select"}
            </button>
          )}
          {doc && ready && !tool.available && (
            <span className="pill pill-info">{t("side.pages", { n: doc.page_count })}</span>
          )}
        </div>

        {doc && (
          <div className="pdf-toolbar-group pdf-toolbar-right">
            <div className="pdf-toolbar-cluster">
              <button
                className="icon-btn"
                disabled={!ready || currentPage <= 1}
                onClick={() => jumpTo(currentPage - 1)}
                title={t("pdf.prev")}
                aria-label={t("pdf.prev")}
              >
                <Icon name="prev" />
              </button>
              <span className="page-indicator">
                {ready ? currentPage : 0}/{total}
              </span>
              <button
                className="icon-btn"
                disabled={!ready || currentPage >= total}
                onClick={() => jumpTo(currentPage + 1)}
                title={t("pdf.next")}
                aria-label={t("pdf.next")}
              >
                <Icon name="next" />
              </button>
            </div>

            <div className="divider-v" style={{ height: 16 }} />

            <div className="pdf-toolbar-cluster">
              <button
                className={`btn btn-sm btn-toggle${focusOnly ? " active" : ""}`}
                aria-pressed={focusOnly}
                onClick={() => setFocusOnly((v) => !v)}
                aria-label={t("pdf.focusOnly")}
                title={t("pdf.focusOnly.title")}
              >
                <Icon name="focus" />
                <span>{t("pdf.focusOnly")}</span>
              </button>
              <button
                className={`btn btn-sm btn-toggle-violet${blockMode ? " active" : ""}`}
                aria-pressed={blockMode}
                onClick={() => setBlockMode((v) => !v)}
                aria-label={t("pdf.blockMode")}
                title={t("pdf.blockMode.title")}
              >
                <Icon name="blocks" />
                <span>{t("pdf.blockMode")}</span>
              </button>
            </div>

            <div className="divider-v" style={{ height: 16 }} />

            <div className="pdf-toolbar-cluster">
              <button
                className="icon-btn"
                disabled={!ready}
                aria-label={zh ? "顺时针旋转此页" : "Rotate page clockwise"}
                title={zh ? "顺时针旋转 90°" : "Rotate 90° clockwise"}
                onClick={() => tool.rotate(currentPage)}
              >
                <Icon name="rotate" />
              </button>
              <button
                className="icon-btn"
                disabled={!ready}
                onClick={() => {
                  setAutoFit(false);
                  setZoom((z) => clampZoom(z - 0.1));
                }}
                title={t("pdf.zoomOut")}
                aria-label={t("pdf.zoomOut")}
              >
                <Icon name="minus" />
              </button>
              <span className="page-indicator" style={{ minWidth: 40 }}>
                {Math.round(zoom * 100)}%
              </span>
              <button
                className="icon-btn"
                disabled={!ready}
                onClick={() => {
                  setAutoFit(false);
                  setZoom((z) => clampZoom(z + 0.1));
                }}
                title={t("pdf.zoomIn")}
                aria-label={t("pdf.zoomIn")}
              >
                <Icon name="add" />
              </button>
              <button
                className="btn btn-sm"
                disabled={!ready}
                onClick={() => {
                  setAutoFit(true);
                  fitWidth();
                }}
                aria-label={t("pdf.fitWidth")}
                title={t("pdf.fitWidth.title")}
              >
                <Icon name="fit" />
                <span>{t("pdf.fitWidth")}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {noText.length > 0 && (
        <div className="warn-strip" role="status">
          {noText.map((w, i) => (
            <div key={`${w.code}-${i}`}>⚠ {warn(w)}</div>
          ))}
        </div>
      )}

      <div ref={setRoot} className="pdf-viewport">
        {!doc && <ImportPrompt onImport={onImport} images={jobs?.enabled} />}
        {doc?.status === "parsing" && <div className="pdf-empty">{t("pdf.parsingWait")}</div>}
        {doc?.status === "error" && !ready && (
          <div className="pdf-empty pdf-empty-error">{t("pdf.loadFailed")}</div>
        )}
        {loadError && <div className="pdf-empty pdf-empty-error">{t("pdf.loadFailed")}</div>}
        {ready &&
          !loadError &&
          pages.map((p) => (
            <PdfPage
              key={`${docId}-${p.page}`}
              pdf={pdf}
              image={
                image && docId && p.preview?.tiles
                  ? {
                      docId,
                      page: p.page,
                      tiles: p.preview.tiles,
                      url: demoFile ? resolveDemoPdfUrl(demoFile) : undefined,
                    }
                  : undefined
              }
              pageNumber={p.page}
              width={p.width}
              height={p.height}
              zoom={zoom}
              scrollRoot={root}
              blocks={blocksByPage.get(p.page) ?? []}
              showBlocks={blockMode}
              fieldBoxes={boxesByPage.get(p.page) ?? []}
              tool={tool}
              activeRowId={activeRow}
              activeFieldKey={focusKey}
              focusOnly={focusOnly}
              pageLabel={`${p.page} / ${total}`}
              onSelectField={onSelectField}
            />
          ))}
      </div>
    </section>
  );
}
