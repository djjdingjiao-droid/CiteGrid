import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import { samples } from "./samples.mjs";
import { makeResult, transition, attachResult, encodeSnapshot } from "../src/resultReducer.ts";
import { openResultStore } from "../src/resultStore.ts";
import { batchScope, planBatch, consentToken, validatePlan, overlaps } from "../src/batchScope.ts";
import { previewTarget, runBatch, failedIds, acceptTrial, restoreBatch } from "../src/batchRunner.ts";

const [example] = samples("records_5x2");
const rule = { ...example.template_snapshot, id: "sample", template_revision: 1 };
function queue(length = 20) {
  return Array.from({ length }, (_, i) => {
    const id = "D" + String(i + 1).padStart(2, "0");
    const sample = i === 0;
    const base = makeResult({
      session_id: "S10",
      doc_id: id,
      filename: id + ".png",
      queue_order: i,
      import_batch_id: "first",
      import_index: i,
      template_id: sample ? rule.id : null,
      template_snapshot: sample ? rule : null,
      rows: sample ? example.rows : [],
      base_revision: 1,
      run_state: sample ? "complete" : "never",
      text_revision_by_page: { 1: 1 },
    });
    if (sample) base.binding.origin = "sample";
    return attachResult(
      { status: "parsed", pages: [{}], sourceStatus: "ready", page_count: 1, blocks: [], warnings: [] },
      base,
    );
  });
}
const scope = (docs, checked = []) => batchScope(docs, new Set(checked), "D01", rule);
const plan = (docs, checked = [], approval = new Map()) => planBatch(scope(docs, checked), rule, approval, 3);
function proposal(base) {
  return {
    doc_id: base.doc_id,
    base_revision: base.base_revision,
    template_revision: 1,
    method: "fixed",
    partial: false,
    coverage: structuredClone(example.coverage),
    issues: [],
    warnings: [],
    fields: {},
    rows: structuredClone(example.rows).map((r, i) => ({
      candidate_id: "P" + i,
      source_refs: [],
      fields: r.fields,
    })),
  };
}
function mock(docs, errors = [], alter = () => {}) {
  const calls = [],
    released = [],
    commits = [];
  let active = 0,
    peak = 0;
  const io = {
    get: (id) => docs.find((d) => d.doc_id === id),
    validate: async (trial) => {
      if (Date.now() >= trial.expires) throw new Error("CANDIDATE_EXPIRED");
    },
    release: async (trial, applied) => released.push([trial.base.doc_id, applied]),
    extract: async (base, request_id, intent) => {
      calls.push({ id: base.doc_id, request_id, intent });
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 2));
      active--;
      if (errors.includes(base.doc_id)) throw new Error("UPSTREAM_FAILED");
      const candidate = proposal(base);
      alter(candidate);
      return {
        base,
        candidate,
        expires: Date.now() + 60000,
        job: {
          request_id,
          doc_id: base.doc_id,
          session_id: base.session_id,
          operation: "extract",
          status: "staged",
          job_id: request_id,
        },
      };
    },
    commit: async (changes, trial, record) => {
      const i = docs.findIndex((d) => d.doc_id === trial.base.doc_id);
      assert.equal(changes.undo.before.result_revision, docs[i].result_revision);
      docs[i] = attachResult(docs[i], changes.next, changes.undo);
      commits.push(record);
    },
  };
  return { io, calls, commits, released, peak: () => peak };
}
const signal = () => new AbortController().signal;
test("S10 explicit selection wins before excluding the sample. Scope is stable and ordered", () => {
  const docs = queue();
  assert.equal(scope(docs, ["D01"]).selected.length, 0);
  assert.equal(scope(docs, ["removed"]).selected.length, 0);
  docs[2].sourceStatus = "recognizing";
  docs[3].sourceStatus = "partial";
  docs[4].run_state = "complete"; // accepted zero, never a default recommendation
  docs[5].binding = { template_id: "other", origin: "explicit", template_revision: 1 };
  docs[6].binding = { template_id: "other", origin: "auto", template_revision: 1 };
  docs[7].import_batch_id = "different";
  docs[8].source_doc_ids = ["D07"];
  const auto = scope([...docs].reverse().concat(docs[9]));
  assert.equal(auto.selected.length, 14);
  assert.equal(auto.selected[0], "D02");
  assert.ok(auto.selected.includes("D07"));
  assert.ok(!auto.selected.includes("D08"));
  assert.deepEqual(overlaps(auto), [["D09", "D07"]]);
  const explicit = scope(docs, ["D01", "D05", "D06", "D03", "D08", "D04"]);
  assert.deepEqual(explicit.selected, ["D04", "D05", "D06", "D08"]);
  assert.deepEqual(explicit.needs_consent, ["D04", "D05", "D06"]);
  assert.throws(() => planBatch(explicit, rule, new Map(), 3), /CONSENT/);
  assert.equal(auto.skipped.find((d) => d.doc_id === "D03").reason, "busy");
  const p = plan(docs);
  docs.push(...queue(21).slice(-1));
  assert.equal(p.selected_ids.length, 14);
  docs[1].result_revision++;
  assert.throws(() => validatePlan(p, docs, rule, 3), /REVISION/);
  const other = queue(2);
  other[1].import_batch_id = "different";
  other[1].binding.template_id = rule.id;
  assert.deepEqual(scope(other).selected, ["D02"]);
});
test("S10 D02 preview reused once, 17 atomic successes + 2 failures, retry exactly 2", async () => {
  const docs = queue(),
    errors = ["D19", "D20"];
  const p = plan(docs),
    m = mock(docs, errors);
  const preview = await previewTarget(p, "D02", m.io, signal());
  assert.equal(m.calls.length, 1);
  assert.equal(docs[1].binding.template_id, null);
  const first = await runBatch(p, preview, m.io, signal());
  assert.equal(first.length, 19);
  assert.equal(m.calls.length, 19);
  assert.equal(m.peak(), 3);
  assert.equal(m.commits.length, 17);
  assert.equal(m.released.length, 17);
  assert.equal(new Set(m.calls.map((c) => c.id)).size, 19);
  assert.equal(m.calls[0].intent, "preview");
  assert.ok(!m.calls.find((c) => c.id === "D01"));
  assert.deepEqual(failedIds(first), errors);
  for (const d of docs.slice(18)) assert.equal(d.binding.template_id, null);
  const second = plan(docs, failedIds(first));
  assert.deepEqual(second.selected_ids, errors);
  errors.length = 0;
  const again = await previewTarget(second, "D19", m.io, signal());
  await runBatch(second, again, m.io, signal());
  assert.equal(m.calls.length, 21);
  assert.equal(new Set(m.calls.map((c) => c.request_id)).size, 21);
  assert.equal(m.commits.length, 19);
  assert.ok(docs.every((d) => d.rows.length === 5 && d.binding.template_id === rule.id));
  assert.equal(docs[0].result_revision, 1);
});
test("AC28 changes to rule, provider, source or expiry stop dispatch before any more calls", async () => {
  const docs = queue(4),
    p = plan(docs),
    m = mock(docs);
  const trial = await previewTarget(p, "D02", m.io, signal());
  assert.throws(() => validatePlan(p, docs, { ...rule, name: "changed" }, 3), /REVISION/);
  assert.throws(() => validatePlan(p, docs, rule, 4), /REVISION/);
  await assert.rejects(runBatch(plan(docs, ["D02"]), trial, m.io, signal()), /REVISION/);
  docs[2].base_revision++;
  await assert.rejects(runBatch(p, trial, m.io, signal()), /REVISION/);
  docs[2].base_revision--;
  trial.expires = 0;
  await assert.rejects(runBatch(p, trial, m.io, signal()), /EXPIRED/);
  assert.equal(m.calls.length, 1);
  assert.equal(m.commits.length, 0);
});
test("AC25 preview cancellation has no writes. Replacement undo restores reviewed data as one unit", async () => {
  const docs = queue(5);
  Object.assign(docs[1], {
    ...example,
    doc_id: "D02",
    session_id: "S10",
    import_batch_id: "earlier",
    queue_order: 1,
  });
  const edit = transition(
    { ...example, doc_id: "D03", session_id: "S10", queue_order: 2, verified: false },
    { type: "edit", row_id: example.rows[0].row_id, key: "amount", value: 850 },
  ).next;
  Object.assign(docs[2], edit);
  const checked = ["D01", "D03", "D02"];
  const range = scope(docs, checked);
  assert.deepEqual(range.needs_consent, ["D02", "D03"]);
  const approvals = new Map(docs.slice(1, 3).map((d) => [d.doc_id, consentToken(d, rule)]));
  const p = plan(docs, checked, approvals),
    m = mock(docs);
  assert.equal(p.per_doc_baselines.D03.replace, true);
  const original = structuredClone(docs);
  const pending = await previewTarget(p, "D02", m.io, signal());
  const stop = new AbortController();
  stop.abort();
  const cancelled = await runBatch(p, pending, m.io, stop.signal);
  assert.deepEqual(
    cancelled.map((r) => r.status),
    ["cancelled", "cancelled"],
  );
  assert.deepEqual(docs, original);
  const trial = await previewTarget(p, "D03", m.io, signal());
  await runBatch(p, trial, m.io, signal());
  assert.equal(m.commits.length, 2);
  assert.equal(docs[2].rows[0].fields.amount.value, 20);
  for (const i of [1, 2]) {
    const { next } = restoreBatch(docs[i], docs[i].batchUndoEntry);
    assert.deepEqual(next.binding, original[i].binding);
    assert.equal(next.verified, original[i].verified);
    assert.equal(next.rows[0].row_id, original[i].rows[0].row_id);
    for (const key of ["value", "citations", "original_citations", "edited"])
      assert.deepEqual(next.rows[0].fields.amount[key], original[i].rows[0].fields.amount[key]);
  }
  const changed = transition(docs[2], {
    type: "edit",
    row_id: docs[2].rows[0].row_id,
    key: "amount",
    value: 42,
  }).next;
  assert.throws(() => restoreBatch(changed, docs[2].batchUndoEntry), /REVISION/);
});
test("AC28 preserve in-flight changes, then undo unmodified cells only", async () => {
  const docs = queue(2);
  Object.assign(docs[1], structuredClone(docs[0]), { doc_id: "D02", queue_order: 1, verified: false });
  const approval = new Map([["D02", consentToken(docs[1], rule)]]);
  const p = plan(docs, ["D02"], approval),
    m = mock(docs, [], (q) => {
      for (const r of q.rows) r.fields.amount.value += 10;
    });
  const trial = await previewTarget(p, "D02", m.io, signal());
  const edit = (d, index, value) =>
    transition(d, { type: "edit", row_id: d.rows[index].row_id, key: "amount", value }).next;
  Object.assign(docs[1], edit(docs[1], 0, 444));
  const change = acceptTrial(p, trial, docs[1]);
  assert.equal(change.protectedCount, 1);
  assert.equal(change.next.rows[0].fields.amount.value, 444);
  assert.equal(change.next.rows[1].fields.amount.value, 409);
  const changed = edit(change.next, 1, 555);
  const restored = restoreBatch(changed, change.undo);
  assert.equal(restored.skipped, 1);
  assert.deepEqual(
    restored.next.rows.map((r) => r.fields.amount.value),
    [444, 555, 90, 399, 18],
  );
});
test("AC27 layout mismatch cannot change binding, zero rows held until explicit consent", async () => {
  const docs = queue(4),
    p = plan(docs),
    m = mock(docs, [], (q) => {
      if (q.doc_id === "D03") {
        q.rows = [];
        q.coverage.observed_rows = 0;
        q.coverage.expected_rows = 0;
      } else if (q.doc_id === "D04") {
        q.partial = true;
        q.issues = [{ code: "LAYOUT_MISMATCH", severity: "block", issue_id: "m" }];
      }
    });
  const result = await runBatch(p, await previewTarget(p, "D02", m.io, signal()), m.io, signal());
  assert.deepEqual(
    result.map((r) => r.status),
    ["committed", "conflict", "conflict"],
  );
  assert.ok(result[1].held);
  assert.equal(docs[2].binding.template_id, null);
  assert.equal(docs[3].binding.template_id, null);
  const approved = acceptTrial(p, result[1].held, docs[2], { allowZero: true });
  assert.equal(approved.next.rows.length, 0);
  assert.equal(approved.next.run_state, "complete");
  assert.deepEqual(failedIds(result), []);
});
test("two IndexedDB clients cannot own the same request or overwrite the winning commit", async () => {
  const factory = new IDBFactory(),
    a = await openResultStore(factory),
    b = await openResultStore(factory);
  const docs = queue(2),
    p = plan(docs),
    base = encodeSnapshot(docs[1]);
  await a.commit(base, null);
  const job = {
    session_id: "S10",
    doc_id: "D02",
    request_id: "first",
    operation: "extract",
    status: "pending",
    result_revision: 1,
    base_revision: 1,
    batch_id: p.batch_id,
    api_key: "secret",
  };
  await a.claim(job, base);
  await assert.rejects(b.claim({ ...job, request_id: "second" }, base), /JOB_CONFLICT/);
  const staged = { ...job, job_id: "j", status: "staged" };
  await a.recordJob(staged);
  const trial = {
    base,
    candidate: proposal(base),
    job: staged,
    expires: Date.now() + 10000,
    batch_id: p.batch_id,
  };
  const { next, undo } = acceptTrial(p, trial, base);
  const rec = {
    session_id: "S10",
    doc_id: "D02",
    batch_id: p.batch_id,
    status: "committed",
    created: Date.now(),
    rows: 5,
    skipped: 0,
    sample_id: "D01",
  };
  await assert.rejects(
    b.commit(next, 1, { undo, batch: rec, job: { ...staged, request_id: "second", status: "applied" } }),
    /JOB_CONFLICT/,
  );
  assert.equal((await a.batches("S10")).length, 0);
  await a.commit(next, 1, { undo, batchUndo: undo, batch: rec, job: { ...staged, status: "applied" } });
  await assert.rejects(b.commit(next, 1, { undo }), /REVISION_CONFLICT/);
  assert.equal((await b.batches("S10")).length, 1);
  assert.equal((await b.jobs("S10"))[0].status, "applied");
  assert.ok(!JSON.stringify(await a.jobs("S10")).includes("secret"));
  assert.equal((await a.undo("S10", "D02", undo.id)).batch_id, p.batch_id);
  a.close();
  b.close();
});

test("lost response after refresh uses a read-only receipt and never repeats the request", async () => {
  const { recoverRequest } = await import("../src/requestRecovery.ts");
  const docs = queue(2),
    d = docs[1];
  const j = {
    session_id: "S10",
    doc_id: "D02",
    operation: "extract",
    request_id: "lost",
    status: "unknown",
    base_revision: 1,
    result_revision: 1,
    template_id: "sample",
    template_revision: 1,
    template_fingerprint: "digest",
    method: "fixed",
  };
  const calls = [];
  const read = {
    lookup: async (key) => {
      calls.push(key);
      return { job_id: "ticket", doc_id: d.doc_id, operation: "extract" };
    },
    inspect: async (key) => {
      calls.push(key);
      return {
        doc_id: d.doc_id,
        job_id: key,
        status: "succeeded",
        operation: "extract",
        candidate: "staged",
        result: proposal(d),
        expires_at: Date.now() / 1000 + 360,
      };
    },
  };
  const recovered = await recoverRequest(j, d, "digest", read);
  assert.equal(recovered.status, "staged");
  assert.equal(recovered.trial.job.request_id, j.request_id);
  assert.deepEqual(calls, ["lost", "ticket"]);
  assert.equal((await recoverRequest(j, d, "changed", read)).status, "stale");
  assert.equal((await recoverRequest(j, { ...d, result_revision: 2 }, "digest", read)).status, "stale");
  assert.equal(
    (
      await recoverRequest(j, d, "digest", {
        ...read,
        lookup: async () => {
          throw Error("network");
        },
      })
    ).status,
    "unknown",
  );
  const consumed = await recoverRequest({ ...j, status: "applied" }, d, "digest", read);
  assert.equal(consumed.status, "applied");
  assert.equal(calls.length, 6);
});
test("cancelling a running queue stops new requests and drops late results", async () => {
  const docs = queue(),
    p = plan(docs),
    m = mock(docs);
  const ctrl = new AbortController();
  const trial = await previewTarget(p, "D02", m.io, ctrl.signal);
  m.io.onProgress = (id, r) => {
    if (id === "D02" && r?.status === "committed") ctrl.abort();
  };
  const result = await runBatch(p, trial, m.io, ctrl.signal);
  assert.equal(result.length, 19);
  assert.ok(m.calls.length <= 3);
  assert.equal(m.commits.length, 1);
  assert.equal(result.filter((r) => r.status === "cancelled").length, 18);
  assert.equal(failedIds(result).length, 0);
  assert.ok(docs.slice(2).every((d) => d.binding.template_id == null));
});

test("AC11 tune amount, synchronize only stale cells, preserve manual rows and prior decisions", async () => {
  const { pendingTargets, changedRule } = await import("../src/incremental.ts");
  const { updateDefinition, isProtected } = await import("../src/resultReducer.ts");
  const docs = queue(2);
  const act = (action) => {
    const { next, undo } = transition(docs[0], action);
    docs[0] = attachResult(docs[0], next, undo);
  };
  const ids = docs[0].rows.map((r) => r.row_id);
  act({ type: "edit", key: "amount", row_id: ids[0], value: 22 });
  act({ type: "confirm", key: "amount", row_id: ids[1] });
  act({ type: "add" });
  const changed = changedRule(
    docs[0],
    { scope: "row", key: "amount", row_id: ids[2] },
    "只读本行实付金额",
    "zh",
  );
  assert.equal(changed.row_schema[3].required, true);
  assert.equal(changed.template_revision, 2);
  const { id, template_revision, ...snapshot } = changed;
  const d = (docs[0] = updateDefinition(docs[0], snapshot, "frozen"));
  assert.equal(d.rows[1].fields.amount.needs_review, true);
  assert.equal(isProtected(d.rows[1].fields.amount), true);
  const pending = pendingTargets(d);
  assert.deepEqual(
    pending,
    ids.slice(2).map((row_id) => ({ scope: "row", key: "amount", row_id })),
  );
  const s = batchScope(docs, new Set(["D01"]), null, changed);
  const p = planBatch(s, changed, new Map([["D01", consentToken(d, changed)]]), 1, "smart", ["amount"]);
  assert.deepEqual(p.per_doc_baselines.D01.targets, pending);
  assert.throws(
    () =>
      planBatch(batchScope(docs, new Set(["D02"]), null, changed), changed, new Map(), 1, "smart", [
        "amount",
      ]),
    /NO_TARGETS/,
  );
  const { io, commits } = mock(docs);
  io.extract = async (base, request_id) => {
    const candidate = proposal(base);
    candidate.method = "smart";
    candidate.template_revision = 2;
    candidate.rows = candidate.rows
      .slice(2)
      .map((row, i) => ({
        ...row,
        target_row_id: ids[i + 2],
        fields: {
          amount: { value: 100 + i, citations: row.fields.amount.citations, model_confidence: 0.99 },
          qty: { value: 9999 },
        },
      }))
      .reverse();
    return {
      base,
      candidate,
      expires: Date.now() + 60000,
      job: { doc_id: "D01", request_id, targets: pending, method: "smart" },
    };
  };
  const trial = await previewTarget(p, "D01", io, signal());
  const res = acceptTrial(p, trial, d);
  assert.deepEqual(
    res.next.rows.map((r) => r.fields.amount.value),
    [22, 399, 100, 101, 102, null],
  );
  assert.deepEqual(
    res.next.rows.map((r) => r.fields.qty.value),
    d.rows.map((r) => r.fields.qty.value),
  );
  assert.deepEqual(pendingTargets(res.next), []);
  const [report] = await runBatch(p, trial, io, signal());
  assert.equal(report.status, "committed");
  assert.deepEqual(commits[0].sync_keys, ["amount"]);
  assert.equal(docs[0].rows.length, 6);
  assert.deepEqual(
    restoreBatch(docs[0], docs[0].batchUndoEntry).next.rows.map((r) => r.fields.amount.value),
    d.rows.map((r) => r.fields.amount.value),
  );
});

test("AC11 incremental candidates cannot write the right key into an unrequested row", async () => {
  const { mergeCandidate } = await import("../src/rowAlignment.ts");
  const [base] = queue(1);
  const candidate = proposal(base);
  for (const [i, r] of candidate.rows.entries()) {
    r.fields.amount.value = 800 + i;
    r.target_row_id = base.rows[i].row_id;
  }
  const targets = [{ scope: "row", key: "amount", row_id: base.rows[3].row_id }];
  const result = mergeCandidate(base, base, candidate, { incremental: true, keys: ["amount"], targets });
  assert.equal(result.written, 1);
  assert.equal(result.next.rows[3].fields.amount.value, 803);
  assert.deepEqual(result.next.rows[1], base.rows[1]);
});

test("AC11 — forced synchronization names exact cells and never overwrites an in-flight edit", async () => {
  const { syncTargets } = await import("../src/incremental.ts");
  const { mergeCandidate } = await import("../src/rowAlignment.ts");
  const [d] = queue(1);
  const edit = (doc, n, value) => {
    const { next, undo } = transition(doc, {
      type: "edit",
      key: "amount",
      row_id: doc.rows[n].row_id,
      value,
    });
    return attachResult(doc, next, undo);
  };
  const base = edit(d, 0, 777);
  const snapshot = transition(base, { type: "add" }).next;
  assert.equal(syncTargets(snapshot, ["amount"], "pending").length, 0);
  assert.equal(syncTargets(snapshot, ["amount"], "refresh").length, 4);
  assert.equal(syncTargets(snapshot, ["amount"], "force").length, 5);
  const scoped = batchScope([base], new Set(["D01"]), null, rule);
  const make = (approvals) => planBatch(scoped, rule, approvals, 0, "fixed", ["amount"], "force");
  assert.throws(() => make(new Map()), /CONSENT_REQUIRED/);
  const p = make(new Map([["D01", consentToken(base, rule)]]));
  const targets = p.per_doc_baselines.D01.targets;
  assert.deepEqual(
    targets,
    base.rows.map((r) => ({ key: "amount", scope: "row", row_id: r.row_id })),
  );
  const candidate = proposal(base);
  candidate.rows.forEach((r, i) => {
    r.target_row_id = base.rows[i].row_id;
    r.fields.amount.value = 81 + i;
    r.fields.qty.value = 999;
  });
  const trial = {
    base,
    candidate,
    expires: Date.now() + 60000,
    job: { doc_id: "D01", targets, method: "fixed", force: true },
    batch_id: p.batch_id,
  };
  const live = edit(base, 1, 888);
  const result = acceptTrial(p, trial, live);
  assert.deepEqual(
    result.next.rows.map((r) => r.fields.amount.value),
    [81, 888, 83, 84, 85],
  );
  assert.deepEqual(
    result.next.rows.map((r) => r.fields.qty.value),
    base.rows.map((r) => r.fields.qty.value),
  );
  assert.equal(result.protectedCount, 1);
  assert.throws(
    () => acceptTrial(p, { ...trial, job: { ...trial.job, force: false } }, live),
    /REVISION_CONFLICT/,
  );
  const excluded = structuredClone(live);
  excluded.coverage.exclusions = [{ page: 1, row_id: base.rows[0].row_id, key: "amount", reason: "later" }];
  assert.equal(
    mergeCandidate(excluded, base, candidate, { force: true, incremental: true, targets }).next.rows[0].fields
      .amount.value,
    777,
  );
});

test("AC11/28 importing after a template edit uses the exact revision and skips an older ineligible sample", async () => {
  const { workspaceTemplates, syncGroup, freezeBindings } = await import("../src/workspaceTemplates.ts");
  const { changedRule } = await import("../src/incremental.ts");
  const { updateDefinition } = await import("../src/resultReducer.ts");
  const { templateDefinition } = await import("../src/templateV2.ts");
  const [original] = queue(1);
  const older = { ...original, doc_id: "old", binding: { ...original.binding, template_revision: 9 } };
  const change = changedRule(
    original,
    { scope: "row", key: "amount", row_id: original.rows[0].row_id },
    "税后金额",
    "zh",
  );
  const current = updateDefinition(original, templateDefinition(change), "freeze");
  const list = [older, current];
  const [tpl] = workspaceTemplates([{ ...change, template_revision: 1 }], list, {});
  assert.equal(tpl.template_revision, 2);
  const pending = syncGroup(list, ["amount"], "pending");
  assert.equal(pending[0].doc_id, current.doc_id);
  assert.throws(() => syncGroup(list, ["amount"], "force"), /MIXED_TEMPLATES/);
  const frozen = freezeBindings([current], rule.id);
  assert.notEqual(frozen[0].template_id, rule.id);
  assert.equal(frozen[0].template_id, frozen[0].binding.template_id);
  assert.deepEqual(frozen[0].rows, current.rows);
  const [ephemeral] = workspaceTemplates([], frozen, {});
  assert.equal(ephemeral.session_only, true);
  assert.equal(ephemeral.template_revision, 2);
});
