import { useState } from "react";
import { enCount, useI18n } from "../i18n";
import type { useDocumentImport } from "../useDocumentImport";
import type { ResultDoc } from "../typesV2";
import type { RecognitionJobs } from "../useRecognitionJobs";
import { ModalDialog } from "./ModalDialog";
import { Icon } from "./Icon";
import type { RecognitionMode } from "../documentV2";
import type { PageInfo } from "../types";

export type Imports = ReturnType<typeof useDocumentImport>;

export function MergeDialog({ imports: m }: { imports: Imports }) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const [drag, setDrag] = useState<number | null>(null);
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= m.mergeOrder.length) return;
    const order = [...m.mergeOrder];
    const [item] = order.splice(from, 1);
    order.splice(to, 0, item);
    m.setMergeOrder(order);
  }
  let page = 1;
  return (
    <ModalDialog
      title={zh ? "合并图片" : "Combine images"}
      open={m.mergeOpen}
      onClose={m.closeMerge}
      width="500px"
      footer={
        <div className="modal-foot-actions">
          <button className="btn" onClick={m.closeMerge}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button
            className="btn btn-primary"
            disabled={m.merging || !m.mergeName.trim()}
            onClick={() => void m.merge()}
          >
            {m.merging ? <span className="spinner" /> : null}
            {zh ? "合并为一份" : "Combine into one"}
          </button>
        </div>
      }
    >
      <div className="combine-form">
        <label>
          {zh ? "新文档名称" : "New document name"}
          <input
            className="text-input"
            value={m.mergeName}
            maxLength={255}
            disabled={m.merging}
            onChange={(e) => m.setMergeName(e.target.value)}
          />
        </label>
        <p>
          {zh
            ? "拖动或使用箭头排序。原件和校对结果都会保留。"
            : "Drag or use the arrows to reorder. Originals and edits are kept."}
        </p>
        <ol>
          {m.mergeOrder.map((id, i) => {
            const d = m.selected.find((d) => d.doc_id === id);
            const start = page;
            page += d?.page_count ?? 1;
            return (
              <li
                key={id}
                draggable={!m.merging}
                onDragStart={() => setDrag(i)}
                onDragOver={(e) => {
                  if (drag !== null) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (drag !== null) move(drag, i);
                  setDrag(null);
                }}
                onDragEnd={() => setDrag(null)}
              >
                <span>
                  {zh ? "第 " : "p. "}
                  {start}
                  {page - 1 !== start ? "–" + (page - 1) : ""}
                  {zh ? " 页" : ""}
                </span>
                <strong className="filename">{d?.filename}</strong>
                {[-1, 1].map((delta) => (
                  <button
                    key={delta}
                    className="icon-btn"
                    disabled={m.merging || i + delta < 0 || i + delta >= m.mergeOrder.length}
                    aria-label={
                      (delta < 0 ? (zh ? "上移 " : "Move up ") : zh ? "下移 " : "Move down ") + d?.filename
                    }
                    onClick={() => move(i, i + delta)}
                  >
                    <Icon name={delta < 0 ? "prev" : "next"} size={16} />
                  </button>
                ))}
              </li>
            );
          })}
        </ol>
        {m.mergeError && <p role="alert">{m.mergeError}</p>}
      </div>
    </ModalDialog>
  );
}

export function sourceLabel(page: PageInfo | undefined, zh: boolean) {
  if (!page) return "";
  if (page.status === "partial") return zh ? "局部识别" : "Region only";
  if (page.status === "blank") return zh ? "空白页" : "Blank";
  if (page.status === "cancelled") return zh ? "已取消" : "Cancelled";
  if (page.status === "failed") return zh ? "识别失败" : "Failed";
  if (page.status === "running") return zh ? "正在识别" : "Reading";
  if (page.source === "native") return zh ? "原生文字" : "Native text";
  if (page.source === "mixed") return zh ? "混合识别" : "Mixed";
  if (page.source === "local_ocr") return zh ? "本地 OCR" : "Local OCR";
  if (page.source === "remote_ocr") return zh ? "外部 OCR" : "External OCR";
  return zh ? "仅预览" : "Preview";
}

export function ReadTools({
  doc,
  page,
  jobs,
  rotation = 0,
}: {
  doc: ResultDoc;
  page: number;
  jobs: RecognitionJobs;
  rotation?: number;
}) {
  const { lang } = useI18n(),
    zh = lang === "zh";
  const work = jobs.tasks[doc.doc_id];
  const failed = doc.pages.filter((p) =>
    ["cancelled", "failed", "pending", "partial"].includes(p.status ?? ""),
  );
  const busy = !!doc.active_job_id || work?.type === "running";
  const progress = work?.progress ?? doc.progress;
  const read = (mode: Exclude<RecognitionMode, "preview">, pages = [page]) =>
    void jobs.start(doc, pages, mode, rotation);
  const result = work?.job?.result;
  const [skipped, setSkipped] = useState<{ job?: string; ids: Set<string> }>({ ids: new Set() });
  const omitted = skipped.job === work?.job_id ? skipped.ids : new Set<string>();
  const regions = result?.regions.filter((r) => !omitted.has(r.region_id)) ?? [];
  const affected = new Set(regions.flatMap((r) => r.affected_block_ids));
  const stale =
    !!result && (doc.result_revision !== work?.result_revision || doc.base_revision !== result.base_revision);
  function choose(id: string, include: boolean) {
    const ids = new Set(omitted);
    if (include) ids.delete(id);
    else ids.add(id);
    setSkipped({ job: work?.job_id, ids });
  }
  const changed = [...Object.values(doc.fields), ...doc.rows.flatMap((r) => Object.values(r.fields))].filter(
    (c) =>
      c.citations.some(
        (ref) =>
          (ref.block_id && affected.has(ref.block_id)) ||
          ref.parent_block_ids?.some((id) => affected.has(id)),
      ),
  ).length;
  const undo = () => void jobs.submit(doc, true);
  if (doc.uploadError)
    return (
      <button className="btn btn-sm" onClick={() => void jobs.reload(doc.doc_id).catch(() => {})}>
        {zh ? "重新连接" : "Reconnect"}
      </button>
    );
  if (busy)
    return (
      <div className="reader-running" role="status">
        <span className="spinner" />
        {zh ? "正在识别" : "Reading"}
        {progress && progress.total > 1 ? " " + progress.done + "/" + progress.total : ""}
        <button className="btn btn-sm" onClick={() => void jobs.cancel(doc)}>
          {zh ? "取消" : "Cancel"}
        </button>
      </div>
    );
  if (work?.type === "applying") return <span className="spinner" />;
  return (
    <>
      <select
        className="select-control select-compact read-select"
        aria-label={zh ? "识别文字" : "Read text"}
        value=""
        onChange={(e) => {
          const key = e.target.value;
          if (key === "external") jobs.showRemote(doc, [page], rotation);
          else if (key === "remote_all")
            jobs.showRemote(
              doc,
              doc.pages.map((p) => p.page),
              0,
            );
          else if (key === "settings") jobs.showRemote();
          else if (key === "failed")
            read(
              "auto",
              failed.map((p) => p.page),
            );
          else if (key === "all")
            read(
              "auto",
              doc.pages.map((p) => p.page),
            );
          else if (key === "undo") undo();
          else if (key) read(key as "auto" | "force" | "native");
        }}
      >
        <option value="" disabled>
          {sourceLabel(doc.pages[page - 1], zh)}
        </option>
        <option value="auto">{zh ? "自动识别此页" : "Read this page"}</option>
        <option value="force">{zh ? "强制 OCR 此页" : "Force OCR on page"}</option>
        <option value="native" disabled={doc.kind !== "pdf"}>
          {zh ? "仅原始文字（PDF）" : "Native text only (PDF)"}
        </option>
        {failed.length > 0 && (
          <option value="failed">
            {zh ? "重试未完成页" : "Retry incomplete pages"} ({failed.length})
          </option>
        )}
        {doc.page_count > 1 && <option value="all">{zh ? "重新识别整份" : "Read all pages"}</option>}
        {jobs.external && (
          <optgroup label={zh ? "需单独确认发送" : "Requires approval"}>
            <option value="external">{zh ? "外部 OCR 识别此页…" : "External OCR for page…"}</option>
            {doc.page_count > 1 && (
              <option value="remote_all">{zh ? "外部 OCR 识别整份…" : "External OCR for all pages…"}</option>
            )}
            <option value="settings">{zh ? "文字识别设置…" : "OCR settings…"}</option>
          </optgroup>
        )}
        {doc.sourceUndoId && <option value="undo">{zh ? "撤销上次识别" : "Undo last recognition"}</option>}
      </select>
      {result && (
        <ModalDialog
          open
          title={zh ? "核对识别结果" : "Review recognized text"}
          width="620px"
          onClose={() => void jobs.cancel(doc)}
          footer={
            <div className="modal-foot-actions">
              <button className="btn" onClick={() => void jobs.cancel(doc)}>
                {zh ? "放弃" : "Discard"}
              </button>
              <button
                className="btn btn-primary"
                disabled={stale || !regions.length}
                onClick={() =>
                  void jobs.submit(
                    doc,
                    false,
                    regions.map((r) => r.region_id),
                  )
                }
              >
                {zh ? "采用新文字" : "Apply text"}
              </button>
            </div>
          }
        >
          <div className="read-preview">
            <strong>{doc.filename}</strong>
            <p>
              {zh
                ? "仅更新成功页的文字，校对值不变。出处变化的字段需要复核。"
                : "Only successful pages will change. Values are kept and changed sources flagged."}
            </p>
            <p>
              {zh
                ? "已有 " + changed + " 个单元格引用此范围。"
                : changed === 1
                  ? "1 cell references this area."
                  : enCount(changed, "cell") + " reference this area."}
            </p>
            {work.job?.warnings.map((w, i) => (
              <p key={i} role="status">
                {zh ? w.message : w.code} · {w.pages?.join(", ")}
              </p>
            ))}
            {result.regions.length > 1 && (
              <div className="region-line">
                <span>
                  {zh
                    ? "已选择 " + regions.length + " / " + result.regions.length + " 个范围"
                    : regions.length + " of " + result.regions.length + " areas selected"}
                </span>
                <button
                  className="inline-action"
                  onClick={() =>
                    setSkipped({
                      job: work?.job_id,
                      ids: new Set(omitted.size ? [] : result.regions.map((r) => r.region_id)),
                    })
                  }
                >
                  {omitted.size ? (zh ? "全选" : "Select all") : zh ? "清空选择" : "Clear selection"}
                </button>
              </div>
            )}
            {stale && (
              <p role="alert">{zh ? "文档已变化，请关闭后重试。" : "Document changed. Discard and retry."}</p>
            )}
            {result.regions.map((r) => (
              <div className="read-area" key={r.region_id}>
                {result.regions.length > 1 && (
                  <input
                    type="checkbox"
                    aria-label={zh ? "采用第 " + r.page + " 页新文字" : "Use page " + r.page}
                    checked={!omitted.has(r.region_id)}
                    onChange={(e) => choose(r.region_id, e.target.checked)}
                  />
                )}
                <details open={result.regions.length === 1}>
                  <summary>
                    {zh ? "第 " + r.page + " 页" : "Page " + r.page} · {r.affected_block_ids.length} →{" "}
                    {r.blocks.length} {zh ? "个文字块" : "blocks"}
                  </summary>
                  <div className="read-columns">
                    <div>
                      <b>{zh ? "原文字" : "Current"}</b>
                      <pre>
                        {doc.blocks
                          .filter((b) => r.affected_block_ids.includes(b.block_id))
                          .map((b) => b.text)
                          .join("\n") || "—"}
                      </pre>
                    </div>
                    <div>
                      <b>
                        {zh ? "新文字" : "New"} ·{" "}
                        {sourceLabel({ page: r.page, width: 0, height: 0, source: r.blocks[0]?.source }, zh)}
                      </b>
                      <pre>{r.blocks.map((b) => b.text).join("\n") || "—"}</pre>
                    </div>
                  </div>
                </details>
              </div>
            ))}
          </div>
        </ModalDialog>
      )}
    </>
  );
}

export function ImportMode({ imports: m }: { imports: Imports }) {
  const zh = useI18n().lang === "zh";
  return (
    <select
      className="import-mode"
      aria-label={zh ? "新文档识别方式" : "Recognition for new documents"}
      value={m.mode}
      onChange={(e) => m.setMode(e.target.value as RecognitionMode)}
    >
      <option value="auto">{zh ? "自动识别" : "Automatic"}</option>
      <option value="preview">{zh ? "仅预览" : "Preview only"}</option>
      <option value="force">{zh ? "强制 OCR" : "Force OCR"}</option>
      <option value="native">{zh ? "仅原始文字（PDF）" : "Native PDF text"}</option>
    </select>
  );
}
