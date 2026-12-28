/** Shared, deterministic file and revision handling for the three import paths. */
import { attachResult, encodeSnapshot, makeResult, uid } from "./resultReducer.ts";
import { templateDefinition } from "./templateV2.ts";
import type {
  BBox,
  Block,
  Citation,
  DocState,
  PageInfo,
  SourceStatus,
  TemplatePreset,
  Warning,
} from "./types";
import type { Cells, ResultDoc, Snapshot } from "./typesV2";

export type Batch = {
  import_batch_id: string;
  request_id: string;
  import_index: number;
  queue_order: number;
};
export type WireSummary = Batch & {
  doc_id: string;
  filename: string;
  kind: "image" | "image_set" | "pdf";
  status: SourceStatus;
  revision: number;
  page_count: number;
  source_doc_ids: string[];
  active_job_id: string | null;
  legacy: boolean;
};
export type WireDocument = WireSummary & {
  pages: PageInfo[];
  blocks: Block[];
  warnings: Warning[];
  undo_id: string | null;
};
export type LayerChange = {
  revision: number;
  changed_regions?: { page: number; bbox: BBox }[];
  changed_pages: number[];
  block_map: Record<string, string>;
  span_map?: Record<string, { block_id: string; span: [number, number] }[]>;
  invalidated_ids: string[];
  undo_id: string | null;
};
export type RecognitionMode = "auto" | "native" | "force" | "preview";
export type ImportItem = Batch & {
  file: File;
  localId: string;
  mode: RecognitionMode;
  template?: TemplatePreset;
  explicit: boolean;
};
export const extensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
};
export const imageAccept =
  ".pdf,.png,.jpg,.jpeg,.webp,.bmp,.tiff,.tif,application/pdf,image/png,image/jpeg,image/webp,image/bmp,image/tiff";

export async function sniffMime(data: Blob) {
  const header = new Uint8Array(await data.slice(0, 16).arrayBuffer());
  const text = String.fromCharCode(...header);
  if (text.startsWith("%PDF-")) return "application/pdf";
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("BM")) return "image/bmp";
  if (/^(II[\x2a\x2b]\0|MM\0[\x2a\x2b])/.test(text)) return "image/tiff";
  if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
  if (text.slice(4, 8) === "ftyp" && /^(heic|heix|hevc|mif1)/.test(text.slice(8))) return "image/heic";
  return "application/octet-stream";
}

export async function clipboardImages(files: File[], date: Date, seq: number, zh: boolean) {
  const result: File[] = [];
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
  const seen = new Set<string>();
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    const mime = await sniffMime(file);
    if (!mime.startsWith("image/") || !extensions[mime]) continue;
    // The same clipboard picture may be exposed both as a File and an item.
    const fingerprint = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    const key = String.fromCharCode(...new Uint8Array(fingerprint));
    if (seen.has(key)) continue;
    seen.add(key);
    const name =
      (zh ? "截图-" : "Screenshot-") + day + "-" + String(seq++).padStart(3, "0") + "." + extensions[mime];
    result.push(new File([file], name, { type: mime }));
  }
  return result;
}

export function allowImagePaste(target: EventTarget | null, modal: boolean, composing: boolean) {
  if (modal || composing || !(target instanceof Element)) return false;
  return !target.closest(
    "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=dialog]",
  );
}

export function importPlan(
  files: File[],
  start: number,
  mode: RecognitionMode = "auto",
  template?: TemplatePreset,
  explicit = false,
) {
  const batch = uid("batch");
  return files.map(
    (file, index): ImportItem => ({
      file,
      localId: uid("local"),
      request_id: uid("upload"),
      import_batch_id: batch,
      import_index: index,
      queue_order: start + index,
      mode,
      template,
      explicit,
    }),
  );
}

export function mergePlan(docs: DocState[], ids: string[], filename: string, order: number) {
  if (ids.length < 2 || new Set(ids).size !== ids.length || !filename.trim())
    throw new Error("INVALID_MERGE");
  return {
    request_id: uid("merge"),
    import_batch_id: uid("batch"),
    import_index: 0,
    queue_order: order,
    filename: filename.trim(),
    sources: ids.map((id) => {
      const d = docs.find((item) => item.doc_id === id);
      if (!d || !d.kind || d.kind === "pdf" || d.active_job_id || !d.page_count || d.base_revision == null)
        throw new Error("INVALID_MERGE");
      return {
        doc_id: id,
        revision: d.base_revision,
        pages: Array.from({ length: d.page_count }, (_, i) => i + 1),
      };
    }),
  };
}

export function fromWire(w: WireDocument): DocState {
  return {
    doc_id: w.doc_id,
    filename: w.filename,
    kind: w.kind,
    pages: w.pages,
    page_count: w.page_count,
    active_job_id: w.active_job_id,
    request_id: w.request_id,
    sourceStatus: w.status,
    sourceUndoId: w.undo_id,
    blocks: w.blocks,
    warnings: w.warnings,
    status: "parsed",
    verified: false,
    fields: {},
  };
}

const revisions = (w: WireDocument) => Object.fromEntries(w.pages.map((p) => [p.page, p.text_revision ?? 0]));

export function imported(w: WireDocument, sid: string, t?: TemplatePreset, explicit = false): ResultDoc {
  const def = t ? templateDefinition(t) : null;
  return attachResult(
    fromWire(w),
    makeResult({
      session_id: sid,
      doc_id: w.doc_id,
      filename: w.filename,
      import_batch_id: w.import_batch_id,
      import_index: w.import_index,
      queue_order: w.queue_order,
      source_doc_ids: w.source_doc_ids,
      base_revision: w.revision,
      text_revision_by_page: revisions(w),
      binding: {
        template_id: t?.id ?? null,
        template_revision: t ? (t.template_revision ?? 1) : 0,
        origin: t ? (explicit ? "explicit" : "auto") : "none",
      },
      template_snapshot: def,
    }),
  );
}

/** Rebind only an explicit, one-to-one mapping supplied by the text transaction.
 * A missing response can never make stale coordinates look current. */
export function refreshSource(d: Snapshot, w: WireDocument, change?: LayerChange): ResultDoc {
  if (
    w.doc_id !== d.doc_id ||
    w.revision < d.base_revision ||
    (change?.revision != null && change.revision !== w.revision)
  )
    throw new Error("REVISION_CONFLICT");
  const base = { ...d, ...fromWire(w) };
  if (d.base_revision === w.revision) return attachResult(base, encodeSnapshot(d));
  const rev = revisions(w);
  const index = new Map(w.blocks.map((b) => [b.block_id, b]));
  let changed = false;
  function mapRefs(refs: Citation[]) {
    let stale = false;
    const mapped = refs.map((ref) => {
      if ((ref.text_revision ?? d.text_revision_by_page[ref.page]) === rev[ref.page]) return ref;
      if (!ref.block_id && change && ref.evidence_id && ref.parent_block_ids?.length) {
        const regions = change.changed_regions?.filter((r) => r.page === ref.page);
        const parents = ref.parent_block_ids.map((id) => change.block_map[id]);
        const [l, t, r, b] = ref.bbox;
        if (
          regions?.length &&
          !regions.some(({ bbox: a }) => l < a[2] && a[0] < r && t < a[3] && a[1] < b) &&
          parents.every((id) => index.get(id)?.page === ref.page)
        ) {
          return { ...ref, parent_block_ids: parents, text_revision: rev[ref.page] };
        }
      }
      const id = ref.block_id && change?.block_map[ref.block_id];
      const span = ref.span;
      if (!id && span && ref.block_id) {
        const piece = change?.span_map?.[ref.block_id]?.find(
          (p) => p.span[0] <= span[0] && p.span[1] >= span[1],
        );
        if (piece && index.get(piece.block_id)?.page === ref.page)
          return {
            ...ref,
            block_id: piece.block_id,
            text_revision: rev[ref.page],
            span: [span[0] - piece.span[0], span[1] - piece.span[0]] as [number, number],
          };
      }
      const next = id && index.get(id);
      if (!next || next.page !== ref.page) {
        stale = true;
        return ref;
      }
      return {
        ...ref,
        block_id: next.block_id,
        text_revision: next.text_revision,
        ...(ref.span ? {} : { bbox: next.bbox, quad: next.quad }),
        ocr_confidence: next.ocr_confidence,
      };
    });
    if (stale) changed = true;
    return { stale, mapped };
  }
  const update = (cells: Cells): Cells =>
    Object.fromEntries(
      Object.entries(cells).map(([key, c]) => {
        const { stale, mapped } = mapRefs(c.citations);
        const restored = !!change && !stale && c.issues.includes("SOURCE_CHANGED");
        if (!stale && !restored) return [key, { ...c, citations: mapped }];
        const issues = stale
          ? [...new Set([...c.issues, "SOURCE_CHANGED"])]
          : c.issues.filter((code) => code !== "SOURCE_CHANGED");
        return [
          key,
          {
            ...c,
            citations: mapped,
            issues,
            needs_review: stale || issues.length > 0,
            evidence_revision: c.evidence_revision + 1,
            confirmed_revision: null,
            evidence_status: stale ? "unverified" : "matched",
          },
        ];
      }),
    );
  const fields = update(d.fields);
  const rows = d.rows.map((r) => ({
    ...r,
    fields: update(r.fields),
    source_refs: mapRefs(r.source_refs).mapped,
  }));
  // New pages published by the initial read do not invalidate an edit on a page already read.
  // Never carry a patch through a reread, user change or an unknown revision.
  const prior = "undoEntry" in d ? (d as ResultDoc).undoEntry : undefined;
  const preserve =
    !change &&
    !changed &&
    "active_job_id" in d &&
    d.active_job_id &&
    prior &&
    !prior.batch_id &&
    prior.id === d.undo.last &&
    prior.before.base_revision === d.base_revision &&
    prior.after_revision === d.result_revision &&
    Object.entries(d.text_revision_by_page).every(([p, n]) => !n || n === rev[+p]);
  const edit = preserve
    ? {
        ...prior,
        after_revision: d.result_revision + 1,
        before: { ...prior.before, text_revision_by_page: rev, base_revision: w.revision },
      }
    : undefined;
  const result = {
    ...encodeSnapshot(d),
    fields,
    rows,
    text_revision_by_page: rev,
    base_revision: w.revision,
    result_revision: d.result_revision + 1,
    verified: changed ? false : d.verified,
    undo: { last: edit?.id, recognition: w.undo_id ?? undefined },
  };
  return { ...attachResult(base, result, edit), undoEntry: edit, batchUndoEntry: undefined };
}

export function hasDropFiles(data: DataTransfer | null) {
  return (
    !!data &&
    (data.files.length > 0 ||
      Array.from(data.types).includes("Files") ||
      Array.from(data.items ?? []).some((i) => i.kind === "file"))
  );
}

export function droppedFiles(data: DataTransfer) {
  const files = Array.from(data.files);
  if (files.length) return files;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}
