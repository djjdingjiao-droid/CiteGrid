import { useState } from "react";
import { GITHUB_URL, useI18n } from "../i18n";
import { ModalDialog } from "./ModalDialog";

const LAUNCH_CMD = "uvx citegrid";

interface Props {
  open: boolean;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function LocalRunModal({ open, onClose, onNotify }: Props) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(LAUNCH_CMD);
      } else {
        const ta = document.createElement("textarea");
        ta.value = LAUNCH_CMD;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      setCopied(true);
      onNotify(t("local.copied", { cmd: LAUNCH_CMD }));
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify(LAUNCH_CMD);
    }
  };

  return (
    <ModalDialog
      open={open}
      title={t("local.title")}
      onClose={onClose}
      footer={
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="pill pill-info">MIT Open Source</span>
            <a className="btn btn-sm btn-star" href={GITHUB_URL} target="_blank" rel="noopener noreferrer">
              ★ {t("top.star")} on GitHub
            </a>
          </div>
          <form method="dialog">
            <button type="submit" className="btn">
              {t("local.gotIt")}
            </button>
          </form>
        </>
      }
    >
      <p className="modal-desc">{t("local.desc")}</p>

      <div className="code-box">
        <code>{LAUNCH_CMD}</code>
        <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleCopy()}>
          {copied ? t("local.copiedBtn") : t("local.copyBtn")}
        </button>
      </div>

      <div className="local-bullets">
        <div>• {t("local.bullet1")}</div>
        <div>• {t("local.bullet2")}</div>
        <div>• {t("local.bullet3")}</div>
      </div>
    </ModalDialog>
  );
}
