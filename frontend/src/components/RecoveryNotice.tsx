import { useState } from "react";
import type { Snapshot } from "../typesV2";
import { encodeSnapshot, hasResult } from "../resultReducer";
import { triggerBlobDownload } from "../exportUtils";
import { useI18n } from "../i18n";
import type { useResultSession } from "../useResultSession";
import { ModalDialog } from "./ModalDialog";
import { ResultExportModal } from "./ResultExportModal";

const messages: Record<string, [string, string]> = {
  SAVE_FAILED: [
    "尚未保存。请导出副本并检查浏览器存储空间。刷新会丢失修改。",
    "Unsaved changes. Export a copy and check browser storage before refreshing.",
  ],
  REVISION_CONFLICT: [
    "其他标签页已修改此文档。当前修改尚未保存，请先导出副本。",
    "Another tab changed this document. Export your unsaved copy before reloading.",
  ],
  RESTORE_PENDING: [
    "部分原件暂时无法加载，已保留校对副本。",
    "Some originals could not be loaded. Your review copies were kept.",
  ],
  CORRUPT_SNAPSHOT: [
    "部分本地数据格式异常。已停止覆盖，请保留现有副本。",
    "Some local data could not be read. The stored copies were kept.",
  ],
  OFFLINE: [
    "无法连接本地服务。重新连接前可下载已有结果。",
    "Local server unavailable. You can download saved results while offline.",
  ],
};
export function RecoveryNotice({
  session,
  docs,
}: {
  session: ReturnType<typeof useResultSession>;
  docs: Snapshot[];
}) {
  const zh = useI18n().lang === "zh";
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState<Snapshot>();
  const { archives, problem } = session;
  const legacy = session.hydrated && !session.caps?.features.results_v2 && session.sessionId;
  const previous = session.unsavedLegacy
    ? [session.unsavedLegacy, ...session.legacyCopies]
    : session.legacyCopies;
  if (!problem && !archives.length && !previous.length && !legacy) return null;
  const saved = [...archives, ...(problem ? docs.filter(hasResult) : [])];
  const backup = (d: Snapshot) =>
    triggerBlobDownload(
      new Blob([JSON.stringify(encodeSnapshot(d), null, 2)], { type: "application/json" }),
      "citegrid-" + d.doc_id + ".json",
    );
  return (
    <div className="session-notice" role="status">
      <span>
        {problem
          ? messages[problem]?.[zh ? 0 : 1]
          : legacy
            ? zh
              ? "旧版服务仅支持 PDF，已保护新版数据。"
              : "Legacy server supports PDFs only. Newer results are protected."
            : zh
              ? "上次会话的原件已失效，校对结果仍可导出。"
              : "Previous originals are unavailable. Saved results can still be exported."}
      </span>
      {saved.length + previous.length > 0 && (
        <button className="inline-action" onClick={() => setOpen(true)}>
          {zh ? "查看副本" : "Saved copies"} ({saved.length + previous.length})
        </button>
      )}
      {problem && (
        <button className="inline-action" onClick={() => void session.retry()}>
          {problem === "REVISION_CONFLICT" ? (zh ? "重新载入" : "Reload") : zh ? "重试" : "Retry"}
        </button>
      )}
      {open && (
        <ModalDialog open title={zh ? "保留的校对结果" : "Saved results"} onClose={() => setOpen(false)}>
          {previous.map((copy, index) => (
            <div className="backup-item" key={"v1-" + index}>
              <span>
                {copy === session.unsavedLegacy ? (zh ? "未保存" : "Unsaved") : "v1"} ·{" "}
                {copy.docs.map((d) => d.filename).join(" · ")}
              </span>
              <button
                className="btn btn-sm"
                onClick={() =>
                  triggerBlobDownload(
                    new Blob([JSON.stringify(copy, null, 2)], { type: "application/json" }),
                    "citegrid-backup-v1.json",
                  )
                }
              >
                {zh ? "下载旧版快照" : "Download v1 backup"}
              </button>
            </div>
          ))}
          {saved.map((d) => (
            <div className="backup-item" key={JSON.stringify([d.session_id, d.doc_id])}>
              <span>
                {d.filename} · {d.template_snapshot?.name}
              </span>
              <button className="btn btn-sm" onClick={() => backup(d)}>
                {zh ? "下载完整快照" : "Full snapshot"}
              </button>
              <button className="btn btn-sm" onClick={() => setExporting(d)}>
                {zh ? "导出" : "Export"}
              </button>
              {archives.includes(d) && (
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    if (
                      window.confirm(
                        zh ? "永久删除这份本地校对副本？" : "Permanently delete this local copy?",
                      )
                    )
                      void session.erase(d).catch(() => session.setProblem("SAVE_FAILED"));
                  }}
                >
                  {zh ? "清理" : "Remove"}
                </button>
              )}
            </div>
          ))}
        </ModalDialog>
      )}
      {exporting && (
        <ResultExportModal
          maxRows={session.caps?.limits.max_export_rows}
          docs={[exporting]}
          offline={!session.caps?.features.export_v2}
          onClose={() => setExporting(undefined)}
          onNotify={() => {}}
        />
      )}
    </div>
  );
}
