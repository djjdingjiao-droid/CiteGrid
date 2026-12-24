import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { FieldType, SchemaField } from "../types";
import { ModalDialog } from "./ModalDialog";

const FIELD_TYPES: FieldType[] = ["String", "Number", "Date", "List"];

interface DraftRow {
  id: string;
  key: string;
  label: string;
  type: FieldType;
  desc: string;
  origLabel: string;
  origDesc: string;
  label_en?: string;
  desc_en?: string;
  origZhLabel?: string;
  origZhDesc?: string;
  isNew: boolean;
}

interface Props {
  open: boolean;
  /** 当前模板的原始双语 Schema（未投影，保留 label/label_en）。 */
  rawSchema: SchemaField[];
  isCustomized: boolean;
  onClose: () => void;
  onApply: (nextSchema: SchemaField[]) => void;
  onResetDefault: () => void;
  onNotify: (msg: string) => void;
}

let draftSeq = 0;

function generateUniqueKey(existing: Set<string>): string {
  let candidate = `custom_${Date.now().toString().slice(-4)}`;
  let suffix = 1;
  while (existing.has(candidate)) {
    candidate = `custom_${Date.now().toString().slice(-4)}_${suffix++}`;
  }
  return candidate;
}

export function SchemaModal({
  open,
  rawSchema,
  isCustomized,
  onClose,
  onApply,
  onResetDefault,
  onNotify,
}: Props) {
  const { lang, t } = useI18n();
  const [rows, setRows] = useState<DraftRow[]>([]);
  const pendingFocusIdRef = useRef<string | null>(null);
  const labelInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  useEffect(() => {
    const focusId = pendingFocusIdRef.current;
    if (!focusId) return;
    const input = labelInputRefs.current.get(focusId);
    if (input) {
      input.focus();
      input.scrollIntoView({ block: "nearest" });
      pendingFocusIdRef.current = null;
    }
  }, [rows]);

  useEffect(() => {
    if (!open) return;
    pendingFocusIdRef.current = null;
    setRows(
      rawSchema.map((f) => {
        const shownLabel = lang === "en" ? f.label_en || f.label : f.label;
        const shownDesc = lang === "en" ? f.desc_en || f.desc : f.desc;
        return {
          id: `r_${++draftSeq}`,
          key: f.key,
          label: shownLabel,
          type: f.type,
          desc: shownDesc,
          origLabel: shownLabel,
          origDesc: shownDesc,
          label_en: f.label_en,
          desc_en: f.desc_en,
          origZhLabel: f.label,
          origZhDesc: f.desc,
          isNew: false,
        };
      }),
    );
  }, [open, rawSchema, lang]);

  const updateRow = (id: string, patch: Partial<DraftRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const addRow = () => {
    const existingKeys = new Set(rows.map((r) => r.key));
    const key = generateUniqueKey(existingKeys);
    const id = `r_${++draftSeq}`;
    pendingFocusIdRef.current = id;
    setRows((prev) => [
      ...prev,
      {
        id,
        key,
        label: "",
        type: "String",
        desc: "",
        origLabel: "",
        origDesc: "",
        isNew: true,
      },
    ]);
  };

  const removeRow = (id: string) => {
    if (rows.length <= 1) {
      onNotify(t("schema.minOne"));
      return;
    }
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const handleApply = () => {
    const cleaned = rows
      .map((r) => ({ ...r, label: r.label.trim(), desc: r.desc.trim() }))
      .filter((r) => r.label.length > 0);
    if (cleaned.length === 0) {
      onNotify(t("schema.minOne"));
      return;
    }

    const nextSchema: SchemaField[] = cleaned.map((r) => {
      if (r.isNew) {
        return {
          key: r.key,
          label: r.label,
          label_en: r.label,
          type: r.type,
          desc: r.desc,
          desc_en: r.desc,
        };
      }
      const labelChanged = r.label !== r.origLabel;
      const descChanged = r.desc !== r.origDesc;
      if (lang === "en") {
        return {
          key: r.key,
          label: r.origZhLabel ?? r.label,
          label_en: labelChanged ? r.label : (r.label_en ?? r.label),
          type: r.type,
          desc: r.origZhDesc ?? r.desc,
          desc_en: descChanged ? r.desc : (r.desc_en ?? r.desc),
        };
      }
      return {
        key: r.key,
        label: r.label,
        label_en: r.label_en,
        type: r.type,
        desc: r.desc,
        desc_en: r.desc_en,
      };
    });

    onApply(nextSchema);
    onClose();
  };

  return (
    <ModalDialog
      open={open}
      title={t("schema.title")}
      width="min(680px, 94vw)"
      onClose={onClose}
      footer={
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="modal-foot-note">{t("schema.typesHint")}</span>
            {isCustomized && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => {
                  onResetDefault();
                  onClose();
                }}
              >
                {t("schema.reset")}
              </button>
            )}
          </div>
          <div className="modal-foot-actions">
            <form method="dialog">
              <button type="submit" className="btn">
                {t("modal.cancel")}
              </button>
            </form>
            <button type="button" className="btn btn-primary" onClick={handleApply}>
              {t("schema.apply")}
            </button>
          </div>
        </>
      }
    >
      <p className="modal-desc">{t("schema.desc")}</p>
      <div className="schema-editor-list">
        {rows.map((row) => (
          <div key={row.id} className="schema-edit-row">
            <input
              ref={(el) => {
                if (el) labelInputRefs.current.set(row.id, el);
                else labelInputRefs.current.delete(row.id);
              }}
              className="modal-input"
              type="text"
              value={row.label}
              placeholder={t("schema.labelPlaceholder")}
              aria-label={t("schema.labelAria")}
              onChange={(e) => updateRow(row.id, { label: e.target.value })}
            />
            <select
              className="modal-input"
              value={row.type}
              aria-label={t("schema.typeAria")}
              onChange={(e) => updateRow(row.id, { type: e.target.value as FieldType })}
            >
              {FIELD_TYPES.map((ft) => (
                <option key={ft} value={ft}>
                  {ft}
                </option>
              ))}
            </select>
            <input
              className="modal-input"
              type="text"
              value={row.desc}
              placeholder={t("schema.descPlaceholder")}
              aria-label={t("schema.descAria")}
              onChange={(e) => updateRow(row.id, { desc: e.target.value })}
            />
            <button
              type="button"
              className="icon-btn"
              title={t("schema.remove")}
              aria-label={t("schema.remove")}
              onClick={() => removeRow(row.id)}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="btn" style={{ alignSelf: "flex-start" }} onClick={addRow}>
        {t("schema.add")}
      </button>
    </ModalDialog>
  );
}
