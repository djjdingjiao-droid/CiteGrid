import { Icon } from "./Icon";
import { useEffect, useState } from "react";
import { exportDocuments } from "../api";
import { IS_DEMO_MODE } from "../config";
import { buildExportRequestPayload, exportClientSide, triggerBlobDownload } from "../exportUtils";
import { useI18n } from "../i18n";
import type { DocState, ExportFormat, SchemaField } from "../types";
import { ModalDialog } from "./ModalDialog";

interface Props {
  open: boolean;
  docs: DocState[];
  schema: SchemaField[];
  onClose: () => void;
  onOpenLocalGuide: () => void;
  onNotify: (msg: string) => void;
}

export function ExportModal({ open, docs, schema, onClose, onOpenLocalGuide, onNotify }: Props) {
  const { lang, t, err } = useI18n();
  const [format, setFormat] = useState<ExportFormat>(IS_DEMO_MODE ? "csv" : "xlsx");
  const [includeCitations, setIncludeCitations] = useState(true);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (open && IS_DEMO_MODE && format === "xlsx") {
      setFormat("csv");
    }
  }, [open, format]);

  const targetDocs = verifiedOnly ? docs.filter((d) => d.verified) : docs;

  const handleExport = async () => {
    if (targetDocs.length === 0) {
      onNotify(t("export.empty"));
      return;
    }

    if (IS_DEMO_MODE) {
      const safeFormat = format === "json" ? "json" : "csv";
      const { filename, count } = exportClientSide(docs, schema, {
        format: safeFormat,
        lang,
        includeCitations,
        verifiedOnly,
      });
      onClose();
      onNotify(t("export.done", { count, filename }));
      return;
    }

    setExporting(true);
    try {
      const payload = buildExportRequestPayload(docs, schema, {
        format,
        lang,
        includeCitations,
        verifiedOnly,
      });
      const { blob, filename } = await exportDocuments(payload);
      triggerBlobDownload(blob, filename);
      onClose();
      onNotify(t("export.done", { count: targetDocs.length, filename }));
    } catch (e: unknown) {
      const code = (e as { code?: string; message?: string })?.code;
      const msg = (e as { message?: string })?.message;
      onNotify(err(code, msg));
    } finally {
      setExporting(false);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={t("export.title")}
      onClose={onClose}
      footer={
        <>
          <span className="modal-foot-note">
            {IS_DEMO_MODE ? t("export.footDemo") : t("export.footLocal")}
          </span>
          <div className="modal-foot-actions">
            <form method="dialog">
              <button type="submit" className="btn">
                {t("modal.cancel")}
              </button>
            </form>
            <button
              type="button"
              className="btn btn-primary"
              disabled={exporting || targetDocs.length === 0}
              onClick={() => void handleExport()}
            >
              {exporting ? (
                <>
                  <span className="spinner" aria-hidden /> {t("export.running")}
                </>
              ) : (
                t("export.confirm")
              )}
            </button>
          </div>
        </>
      }
    >
      <div className="export-grid">
        <button
          type="button"
          className={`export-card${format === "xlsx" ? " active" : ""}${IS_DEMO_MODE ? " disabled-card" : ""}`}
          disabled={IS_DEMO_MODE}
          aria-pressed={format === "xlsx"}
          onClick={() => setFormat("xlsx")}
        >
          <strong><Icon name="table" /> Excel (.xlsx)</strong>
          <span>{IS_DEMO_MODE ? t("export.xlsxDemoHint") : t("export.xlsxDesc")}</span>
        </button>

        <button
          type="button"
          className={`export-card${format === "csv" ? " active" : ""}`}
          aria-pressed={format === "csv"}
          onClick={() => setFormat("csv")}
        >
          <strong><Icon name="file" /> CSV (.csv)</strong>
          <span>{t("export.csvDesc")}</span>
        </button>

        <button
          type="button"
          className={`export-card${format === "json" ? " active" : ""}`}
          aria-pressed={format === "json"}
          onClick={() => setFormat("json")}
        >
          <strong><Icon name="code" /> JSON (.json)</strong>
          <span>{t("export.jsonDesc")}</span>
        </button>
      </div>

      {IS_DEMO_MODE && (
        <div className="tip-banner" style={{ marginBottom: 0 }}>
          <Icon name="info" />
          <div>
            {t("export.demoBanner")}{" "}
            <button
              type="button"
              className="inline-action"
              onClick={() => {
                onClose();
                onOpenLocalGuide();
              }}
            >
              {t("export.demoRunLocal")}
            </button>
          </div>
        </div>
      )}

      <div className="export-options">
        <label className="check-row">
          <input
            type="checkbox"
            checked={includeCitations}
            onChange={(e) => setIncludeCitations(e.target.checked)}
          />
          <span>{t("export.includeCitations")}</span>
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={verifiedOnly}
            onChange={(e) => setVerifiedOnly(e.target.checked)}
          />
          <span>{t("export.verifiedOnly")}</span>
        </label>
      </div>

      <div className="export-summary">
        {t("export.summary", {
          docs: targetDocs.length,
          fields: schema.length,
          format: format.toUpperCase(),
          lang: lang === "en" ? "EN" : "中文",
          cite: includeCitations ? t("export.summaryCite") : "",
        })}
      </div>
    </ModalDialog>
  );
}
