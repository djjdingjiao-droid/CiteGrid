import test from "node:test";
import assert from "node:assert/strict";
import { remoteEndpoint, prepareConsent, confirmRemote, newSettings } from "../src/remoteOCR.ts";
import { samples } from "./samples.mjs";

const profile = {
  ...newSettings(),
  endpoint: "http://127.0.0.1:9513/ocr",
  api_key: "test-ocr-only",
  version: 4,
};
const d = samples("records_5x2")[0],
  area = {
    doc_id: d.doc_id,
    base_revision: d.base_revision,
    rotation: 90,
    targets: [{ page: 1, bbox: [0.1, 0.2, 0.7, 0.6] }],
  };
test("independent explicit approval covers host, exact crop, rotation, target and credentials", () => {
  assert.equal(remoteEndpoint(profile).host, "127.0.0.1:9513");
  const draft = prepareConsent(profile, area, 1, 100);
  assert.throws(() => confirmRemote(profile, draft, area, false, 101), /CONSENT/);
  assert.throws(() => confirmRemote(profile, draft, { ...area, rotation: 0 }, true, 101), /CONSENT/);
  assert.throws(
    () => confirmRemote(profile, draft, { ...area, targets: [{ page: 1 }] }, true, 101),
    /CONSENT/,
  );
  assert.throws(() => confirmRemote({ ...profile, version: 5 }, draft, area, true, 101), /CONSENT/);
  assert.throws(() => confirmRemote({ ...profile, api_key: "changed" }, draft, area, true, 101), /CONSENT/);
  assert.throws(() => confirmRemote(profile, draft, area, true, 402), /CONSENT/);
  const body = confirmRemote(profile, draft, area, true, 102);
  assert.equal(body.provider, "http_v1");
  assert.equal(body.remote.consent.host, "127.0.0.1:9513");
  assert.equal(body.remote.consent.purpose, "recognize");
  assert.deepEqual(body.remote.consent.targets, area.targets);
  assert.deepEqual(body.remote.credentials, { api_key: profile.api_key });
  assert.ok(!JSON.stringify(body).includes(d.filename));
  assert.throws(() => confirmRemote(profile, draft, area, true, 103), /CONSENT/);
});
test("test settings cannot authorize real files or use a model API key", () => {
  const baidu = {
    ...profile,
    provider: "baidu_general",
    secret_key: "ocr-secret",
    llm_config: { api_key: "model-only" },
  };
  const approval = prepareConsent(baidu, undefined, 1, 100);
  assert.throws(() => confirmRemote(baidu, approval, area, true, 101), /CONSENT/);
  const req = confirmRemote(baidu, approval, undefined, true, 101);
  assert.equal(req.remote.consent.purpose, "test");
  assert.equal(req.remote.consent.max_requests, 2);
  assert.equal(req.remote.consent.host, "aip.baidubce.com");
  assert.ok(!req.remote.endpoint && !req.targets && !req.doc_id && !req.remote.consent.doc_id);
  assert.ok(!JSON.stringify(req).includes("model-only"));
  for (const endpoint of [
    "https://example.com?api_key=1",
    "https://abc:def@example.com",
    "http://apps.test",
    "https://test/#a",
    "http://localhost.example.org",
  ]) {
    assert.throws(() => remoteEndpoint({ ...profile, endpoint }), /INVALID_OCR_CONFIG/);
  }
});

import { recoverLayer, recognitionPointers } from "../src/requestRecovery.ts";
test("recover a lost text apply receipt only for its own document and adjacent version", async () => {
  const original = { session_id: "current", doc_id: "one", base_revision: 2 };
  const before = { ...original, operation: "apply", request_id: "lost", status: "pending" };
  const change = {
    doc_id: "one",
    revision: 3,
    undo_id: "u",
    block_map: { old: "new" },
    changed_pages: [1],
    invalidated_ids: [],
  };
  const data = [
    before,
    { ...before, session_id: "other" },
    { ...before, doc_id: "two" },
    { ...before, operation: "extract" },
  ];
  const calls = [];
  const lookup = async (id) => {
    calls.push(id);
    return { operation: "apply", doc_id: "one", receipt: change };
  };
  assert.deepEqual(await recoverLayer(original, 3, data, lookup), change);
  assert.equal(await recoverLayer(original, 4, data, lookup), undefined);
  assert.equal(
    await recoverLayer(original, 3, data, async () => ({
      operation: "apply",
      doc_id: "two",
      receipt: change,
    })),
    undefined,
  );
  assert.equal(
    await recoverLayer(original, 3, data, async () => {
      throw Error("offline");
    }),
    undefined,
  );
  assert.deepEqual(calls, ["lost"]);
});
test("recognition recovery selects only live jobs in this session, never resubmitting", async () => {
  const doc = { session_id: "here", doc_id: "d", base_revision: 2, result_revision: 4 };
  const job = { ...doc, operation: "recognize", request_id: "pending", status: "unknown" };
  const records = [
    job,
    { ...job, session_id: "elsewhere" },
    { ...job, status: "cancelled" },
    { ...job, base_revision: 3 },
  ];
  const calls = [];
  const result = await recognitionPointers([doc], records, async (id) => {
    calls.push(id);
    return { operation: "recognize", doc_id: "d", job_id: "one", candidate: "staged", status: "succeeded" };
  });
  assert.deepEqual(result, [{ ...job, job_id: "one" }]);
  assert.deepEqual(calls, ["pending"]);
  assert.deepEqual(
    await recognitionPointers([doc], [job], async () => ({
      operation: "recognize",
      doc_id: "d",
      job_id: "one",
      status: "succeeded",
      candidate: "applied",
    })),
    [],
  );
});
