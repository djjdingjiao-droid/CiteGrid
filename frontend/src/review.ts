import { isExcluded } from "./resultReducer.ts";
import type { Citation } from "./types";
import type { Target, Snapshot, Cells } from "./typesV2";

export type ReviewTarget = Target & { doc_id: string };

export function reviewTargets(docs: Snapshot[]) {
  const out: ReviewTarget[] = [];
  for (const d of [...docs].sort((a, b) => a.queue_order - b.queue_order)) {
    const t = d.template_snapshot;
    if (!t) continue;
    const issues = new Set(
      d.issues
        .filter((i) => !i.resolution && i.severity !== "info")
        .map((i) => JSON.stringify([i.row_id ?? null, i.key ?? null])),
    );
    function add(fields: Cells, row_id: string | null, keys: string[]) {
      for (const [i, key] of keys.entries()) {
        const c = fields[key];
        if (
          (c?.needs_review ||
            c?.warning ||
            issues.has(JSON.stringify([row_id, key])) ||
            (i === 0 && issues.has(JSON.stringify([row_id, null])))) &&
          !isExcluded(d, row_id, key)
        )
          out.push({ doc_id: d.doc_id, key, row_id });
      }
    }
    add(
      d.fields,
      null,
      t.schema.map((f) => f.key),
    );
    const keys = t.row_schema.map((f) => f.key);
    for (const r of d.rows) add(r.fields, r.row_id, keys);
  }
  return out;
}

export function nextReview(docs: Snapshot[], at?: ReviewTarget) {
  const items = reviewTargets(docs);
  if (!at) return items[0];
  const index = items.findIndex((i) => i.doc_id === at.doc_id && i.key === at.key && i.row_id === at.row_id);
  if (index !== -1) return items[index + 1] ?? items[0];
  const here = docs.find((d) => d.doc_id === at.doc_id);
  if (!here) return items[0];
  const order = (row: string | null) => (row ? (here.rows.find((r) => r.row_id === row)?.order ?? 0) : 0);
  const cols = at.row_id ? here.template_snapshot?.row_schema : here.template_snapshot?.schema;
  const column = (key: string) => cols?.findIndex((f) => f.key === key) ?? -1;
  return (
    items.find(
      (i) =>
        i.doc_id === at.doc_id &&
        (order(i.row_id) > order(at.row_id) || (i.row_id === at.row_id && column(i.key) > column(at.key))),
    ) ??
    items.find((i) => docs.some((d) => d.doc_id === i.doc_id && d.queue_order > here.queue_order)) ??
    items[0]
  );
}

export function hitSources<T extends Target & { citation: Citation }>(
  boxes: T[],
  [u, v]: [number, number],
): T[] {
  const seen = new Set<string>();
  return boxes.filter((box) => {
    const [l, t, r, b] = box.citation.bbox;
    if (u < l || v < t || u >= r || v >= b) return false;
    const label = JSON.stringify([box.key, box.row_id]);
    if (seen.has(label)) return false;
    seen.add(label);
    return true;
  });
}
