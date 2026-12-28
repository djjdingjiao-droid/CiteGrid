/** Read-only compatibility data. A legacy server never owns v2 results. */
import type { DocState, DocStatus, FieldResult } from "./types";
import type { PersistedDocSnapshot, SessionDocsSnapshot } from "./fieldUtils";

export const SESSION_DOCS_STORAGE_KEY = "citegrid_session_docs";
const prefix = SESSION_DOCS_STORAGE_KEY + ":v1:";
const validStatuses = new Set<DocStatus>(["parsing", "parsed", "extracting", "extracted", "error"]);

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("CORRUPT_SNAPSHOT");
}
function scalar(value: unknown) {
  return (
    value == null ||
    typeof value === "string" ||
    Number.isFinite(value) ||
    (Array.isArray(value) && value.every((v) => typeof v === "string"))
  );
}

/** Only the original field and citation properties belong in a v1 backup. */
function field(f: FieldResult): FieldResult {
  check(
    f && !("cell_revision" in f) && Object.hasOwn(f, "value") && scalar(f.value) && scalar(f.original_value),
  );
  check(Array.isArray(f.citations));
  const { value, original_value, edited, confidence, not_found, needs_review, warning, schema_fingerprint } =
    f;
  const citations = f.citations.map((c) => {
    check(
      c &&
        Number.isInteger(c.page) &&
        c.page > 0 &&
        (c.block_id == null || typeof c.block_id === "string") &&
        Array.isArray(c.bbox) &&
        c.bbox.length === 4 &&
        c.bbox.every(Number.isFinite) &&
        (c.source === undefined || c.source === "native"),
    );
    return { page: c.page, block_id: c.block_id, bbox: c.bbox };
  });
  return {
    value,
    original_value,
    edited,
    confidence,
    not_found,
    needs_review,
    warning,
    citations,
    ...(schema_fingerprint !== undefined ? { schema_fingerprint } : {}),
  };
}

function legacyDoc(item: PersistedDocSnapshot): PersistedDocSnapshot {
  check(
    item &&
      typeof item === "object" &&
      !("rows" in item) &&
      !("binding" in item) &&
      !("row_schema" in item) &&
      (!("structure" in item) || item.structure === "single") &&
      !("template_snapshot" in item) &&
      !("version" in item && item.version !== 1),
  );
  check(
    typeof item.doc_id === "string" &&
      item.doc_id &&
      !item.doc_id.startsWith("local_") &&
      typeof item.filename === "string",
  );
  check(item.fields && typeof item.fields === "object" && !Array.isArray(item.fields));
  const fields = Object.fromEntries(Object.entries(item.fields).map(([key, value]) => [key, field(value)]));
  const warnings = (item.warnings ?? []).map(({ code, message, pages }) => ({ code, message, pages }));
  return {
    doc_id: item.doc_id,
    filename: item.filename,
    template_id:
      typeof item.template_id === "string" && item.template_id.trim() ? item.template_id : undefined,
    status: validStatuses.has(item.status) ? item.status : "parsed",
    error: typeof item.error === "string" ? item.error : undefined,
    fields,
    verified: !!item.verified,
    warnings,
  };
}

function readKey(key: string): SessionDocsSnapshot | null {
  const raw = localStorage.getItem(key);
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw) as SessionDocsSnapshot;
    check(
      parsed?.version === 1 &&
        typeof parsed.session_id === "string" &&
        parsed.session_id &&
        Array.isArray(parsed.docs),
    );
    check(key === SESSION_DOCS_STORAGE_KEY || key === prefix + parsed.session_id);
    const docs = parsed.docs.map(legacyDoc);
    check(new Set(docs.map((d) => d.doc_id)).size === docs.length);
    return {
      version: 1,
      session_id: parsed.session_id,
      docs,
      active_template_id: typeof parsed.active_template_id === "string" ? parsed.active_template_id : "",
      active_doc_id: typeof parsed.active_doc_id === "string" ? parsed.active_doc_id : null,
    };
  } catch {
    throw new Error("CORRUPT_SNAPSHOT");
  }
}

export function loadSessionSnapshot(sessionId?: string) {
  try {
    const primary = readKey(SESSION_DOCS_STORAGE_KEY);
    if (!sessionId || primary?.session_id === sessionId) return primary;
    return readKey(prefix + sessionId);
  } catch {
    return null;
  }
}

export function readLegacySessions(onInvalid?: () => void) {
  const results: SessionDocsSnapshot[] = [];
  try {
    const keys = new Set([SESSION_DOCS_STORAGE_KEY]);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
    for (const key of keys) {
      try {
        const next = readKey(key);
        if (next && !results.some((s) => s.session_id === next.session_id)) results.push(next);
      } catch {
        onInvalid?.();
      }
    }
  } catch {
    onInvalid?.();
  }
  return results;
}

export function assertLegacyDocs(docs: DocState[]) {
  for (const d of docs) {
    if (
      d.version === 2 ||
      d.rows !== undefined ||
      d.binding ||
      d.template_snapshot ||
      (d.structure && d.structure !== "single") ||
      Object.values(d.fields).some(
        (c) =>
          c.cell_revision !== undefined ||
          c.evidence_revision !== undefined ||
          c.origin !== undefined ||
          c.citations?.some((ref) => ref.source && ref.source !== "native"),
      )
    ) {
      throw new Error("INCOMPATIBLE_STRUCTURE");
    }
  }
}

export function legacySnapshot(
  sessionId: string,
  activeTemplateId: string,
  activeDocId: string | null,
  docs: DocState[],
  pendingRecovery: PersistedDocSnapshot[] = [],
): SessionDocsSnapshot {
  assertLegacyDocs(docs);
  const persisted = docs
    .filter((d) => !d.doc_id.startsWith("local_") && d.status !== "parsing")
    .map<PersistedDocSnapshot>((d) =>
      legacyDoc({
        ...d,
        status:
          d.status === "extracting" ? (Object.keys(d.fields).length ? "extracted" : "parsed") : d.status,
        warnings: d.warnings.filter((w) => w.code !== "NO_TEXT_LAYER"),
      }),
    );
  persisted.push(...pendingRecovery.map(legacyDoc));
  check(new Set(persisted.map((d) => d.doc_id)).size === persisted.length);
  return {
    version: 1,
    session_id: sessionId,
    active_template_id: activeTemplateId,
    docs: persisted,
    active_doc_id:
      activeDocId && persisted.some((d) => d.doc_id === activeDocId)
        ? activeDocId
        : (persisted[0]?.doc_id ?? null),
  };
}

export function saveSessionSnapshot(
  sessionId: string,
  activeTemplateId: string,
  activeDocId: string | null,
  docs: DocState[],
  pendingRecovery: PersistedDocSnapshot[] = [],
): void {
  const payload = legacySnapshot(sessionId, activeTemplateId, activeDocId, docs, pendingRecovery);
  try {
    // Do not rotate another session's last compatible copy on a downgrade.
    const primary = readKey(SESSION_DOCS_STORAGE_KEY);
    const scoped = prefix + sessionId;
    const key =
      primary?.session_id === sessionId || (!primary && localStorage.getItem(scoped) == null)
        ? SESSION_DOCS_STORAGE_KEY
        : scoped;
    const old = key === SESSION_DOCS_STORAGE_KEY ? primary : readKey(key);
    if (!payload.docs.length) {
      if (old?.session_id === sessionId) localStorage.removeItem(key);
      return;
    }
    const encoded = JSON.stringify(payload);
    localStorage.setItem(key, encoded);
    if (localStorage.getItem(key) !== encoded) throw new Error("SAVE_FAILED");
  } catch (e) {
    if (e instanceof Error && e.message === "CORRUPT_SNAPSHOT") throw e;
    throw new Error("SAVE_FAILED");
  }
}
