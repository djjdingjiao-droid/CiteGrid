import { useEffect, useRef, useState } from "react";
import { formatFieldValue, isFieldNeedsReview } from "../fieldUtils";
import { useI18n } from "../i18n";
import type { DocState, FieldType, SchemaField } from "../types";

interface Props {
  docs: DocState[];
  activeDocId: string | null;
  activeFieldKey: string | null;
  schema: SchemaField[];
  templateName: string;
  onSelectCell: (docId: string, fieldKey?: string) => void;
  onCommitEdit: (docId: string, fieldKey: string, rawText: string, type: FieldType) => void;
}

interface EditingCell {
  docId: string;
  fieldKey: string;
}

export function SummaryGrid({
  docs,
  activeDocId,
  activeFieldKey,
  schema,
  templateName,
  onSelectCell,
  onCommitEdit,
}: Props) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<EditingCell | null>(null);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurRef = useRef(false);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  if (docs.length === 0) {
    return <div className="data-empty">{t("grid.empty")}</div>;
  }

  const startEdit = (doc: DocState, field: SchemaField) => {
    const f = doc.fields[field.key];
    skipBlurRef.current = false;
    setDraft(formatFieldValue(f?.value ?? null));
    setEditing({ docId: doc.doc_id, fieldKey: field.key });
    onSelectCell(doc.doc_id, field.key);
  };

  const cancelEdit = () => {
    skipBlurRef.current = true;
    setEditing(null);
  };

  const commitEdit = (docId: string, field: SchemaField) => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    setEditing(null);
    onCommitEdit(docId, field.key, draft, field.type);
  };

  return (
    <div className="grid-wrap" tabIndex={0} role="region" aria-label={t("grid.aria")}>
      <table className="data-grid">
        <caption>{t("grid.caption", { name: templateName })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("grid.colDoc")}</th>
            <th scope="col" style={{ textAlign: "center" }}>
              {t("grid.colStatus")}
            </th>
            {schema.map((col) => (
              <th key={col.key} scope="col" title={col.desc || col.label}>
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {docs.map((d) => {
            const isRowActive = d.doc_id === activeDocId;
            const hasWarn = Object.values(d.fields).some((f) => isFieldNeedsReview(f));
            return (
              <tr key={d.doc_id} className={isRowActive ? "active-row" : ""}>
                <th scope="row" onClick={() => onSelectCell(d.doc_id)}>
                  <div className="filename" title={d.filename}>
                    <span>{d.filename}</span>
                  </div>
                </th>
                <td style={{ textAlign: "center" }} onClick={() => onSelectCell(d.doc_id)}>
                  {renderStatusBadge(d, hasWarn, t("grid.statusPending"))}
                </td>
                {schema.map((col) => {
                  const f = d.fields[col.key];
                  const isAct = d.doc_id === activeDocId && col.key === activeFieldKey;
                  const isEditing = editing?.docId === d.doc_id && editing.fieldKey === col.key;
                  const warn = isFieldNeedsReview(f);
                  const textVal = formatFieldValue(f?.value ?? null);
                  const isEmpty = !f || f.not_found || textVal === "";

                  if (isEditing) {
                    return (
                      <td
                        key={col.key}
                        className="active-cell"
                        data-doc={d.doc_id}
                        data-key={col.key}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          ref={inputRef}
                          className="grid-inline-input"
                          type="text"
                          value={draft}
                          aria-label={col.label}
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              e.stopPropagation();
                              commitEdit(d.doc_id, col);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelEdit();
                            }
                          }}
                          onBlur={() => commitEdit(d.doc_id, col)}
                        />
                      </td>
                    );
                  }

                  const cls = [isAct ? "active-cell" : "", warn ? "warn-cell" : "", isEmpty ? "empty-cell" : ""]
                    .filter(Boolean)
                    .join(" ");

                  const display = isEmpty
                    ? t("grid.cellNotFound")
                    : `${warn ? "⚠ " : ""}${f?.edited ? "✎ " : ""}${textVal}`;

                  return (
                    <td
                      key={col.key}
                      className={cls}
                      data-doc={d.doc_id}
                      data-key={col.key}
                      title={t("grid.cellTitle", { val: isEmpty ? t("data.field.notFound") : textVal })}
                      onClick={() => onSelectCell(d.doc_id, col.key)}
                      onDoubleClick={() => startEdit(d, col)}
                    >
                      {display}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function renderStatusBadge(d: DocState, hasWarn: boolean, pendingText: string) {
  if (d.status === "parsing" || d.status === "extracting") {
    return (
      <span className="pill pill-info">
        <span className="spinner" aria-hidden />
      </span>
    );
  }
  if (d.status === "error") return <span className="pill pill-danger">✕</span>;
  if (d.verified) return <span className="pill pill-ok">✓</span>;
  if (hasWarn) return <span className="pill pill-warn">⚠</span>;
  return <span className="pill pill-info">{pendingText}</span>;
}
