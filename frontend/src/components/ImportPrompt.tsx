import { useI18n } from "../i18n";
import { Icon } from "./Icon";

export function ImportPrompt({ onImport, images }: { onImport: () => void;images?:boolean }) {
  const { t,lang } = useI18n();
  const zh=lang==="zh";
  return (
    <div className="import-prompt">
      <svg className="import-illustration" viewBox="0 0 200 148" fill="none" aria-hidden="true">
        <g strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
          <g transform="rotate(-9 88 74)">
            <rect x="42" y="14" width="92" height="117" rx="6" fill="var(--bg-panel)" stroke="var(--border-strong)" />
            <path d="M57 33h31" stroke="var(--text-secondary)" strokeWidth="4"/>
            <path d="M57 45h60M57 53h47M57 77h58M57 85h36M57 108h25M57 116h36" stroke="var(--border-strong)" strokeWidth="3"/>
            <rect x="54" y="60" width="44" height="10" rx="2" fill="var(--accent-soft)" stroke="var(--accent)"/>
            <path d="M59 65h30" stroke="var(--accent)" strokeWidth="2"/>
          </g>
          <rect x="103" y="76" width="71" height="54" rx="6" fill="var(--bg-panel)" stroke="var(--accent)"/>
          <path d="M104 90h69m-69 13h69m-69 13h69m-47-40v53m24-53v53" stroke="var(--border)"/>
          <path d="M103 90V82q0-6 6-6h59q6 0 6 6v8Z" fill="var(--accent)"/>
          <path d="M108 82h10m12 0h10m16 0h10" stroke="white" strokeWidth="2.5"/>
          <rect x="127" y="91" width="22" height="11" rx="1" fill="var(--accent-soft)" stroke="var(--accent)"/>
          <path d="M99 63h39v9m-4-4 4 4 4-4" stroke="var(--accent)" />
          <circle cx="99" cy="63" r="2.5" fill="var(--accent)" />
        </g>
      </svg>
      <h2>{images?(zh?"从文档开始":"Start with a document"):t("pdf.empty")}</h2>
      <p>{images?(zh?"拖入 PDF 或图片，也可直接粘贴截图":"Drop PDFs or images here, or paste a screenshot."):t("pdf.dropHint")}</p>
      <button className="btn btn-primary" onClick={onImport}><Icon name="upload" />{images?(zh?"导入文档":"Import documents"):t("pdf.choose")}</button>
    </div>
  );
}
