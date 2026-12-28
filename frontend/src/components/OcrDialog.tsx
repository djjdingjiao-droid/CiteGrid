import { useEffect, useRef, useState } from "react";
import { request } from "../api";
import { operationMessage, postV2 } from "../clientV2";
import { useI18n } from "../i18n";
import {
  confirmRemote,
  newSettings,
  prepareConsent,
  remoteEndpoint,
  type Approval,
  type OCRSettings,
  type Provider,
  type RangeRequest,
} from "../remoteOCR";
import { isV2 } from "../resultReducer";
import type { DocState } from "../types";
import type { RecognitionJobs } from "../useRecognitionJobs";
import type { SelectionTool } from "../useSelection";
import { ModalDialog } from "./ModalDialog";
import "../ocr.css";

type Settings = { active?: Provider; http_v1: OCRSettings; baidu_general: OCRSettings };
type Props = { jobs: RecognitionJobs; doc: DocState | null; tool: SelectionTool };
type Proof = {
  draft: Approval;
  target?: RangeRequest;
  tiles: number;
  url: string;
  tile: number;
  page: number;
  width: number;
  height: number;
  started: number;
};
type ProbeReply = {
  ok: boolean;
  line_count: number;
  has_boxes: boolean;
  has_scores: boolean;
  latency_ms: number;
};

async function preview(
  target: RangeRequest | undefined,
  tile: number,
  profile: OCRSettings,
  signal: AbortSignal,
): Promise<Proof> {
  const started = performance.now();
  const response = target
    ? await request("/api/v2/documents/" + encodeURIComponent(target.doc_id) + "/recognitions/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        cache: "no-store",
        body: JSON.stringify({
          base_revision: target.base_revision,
          targets: target.targets,
          rotation: target.rotation,
          tile,
        }),
      })
    : await request("/api/v2/ocr/test-image", { signal, cache: "no-store" });
  const tiles = Number(response.headers.get("X-OCR-Tiles") ?? 1);
  const draft = prepareConsent(profile, target, tiles, Number(response.headers.get("X-Server-Time")));
  const blob = await response.blob();
  if (!blob.size || blob.type !== "image/png" || signal.aborted) throw new Error("INVALID_REQUEST");
  const page = Number(response.headers.get("X-OCR-Page") ?? 0);
  const width = Number(response.headers.get("X-Image-Width") ?? 600),
    height = Number(response.headers.get("X-Image-Height") ?? 120);
  return { target, draft, tiles, tile, url: URL.createObjectURL(blob), page, width, height, started };
}

function Configure({
  settings,
  save,
  doc,
  jobs,
  tool,
}: Props & { settings: Settings; save: (s: Settings) => void }) {
  const zh = useI18n().lang === "zh";
  const target = jobs.remote?.target;
  const [profiles, setProfiles] = useState(settings);
  const [chosen, setChosen] = useState<Provider>(settings.active ?? "http_v1");
  const [proof, setProof] = useState<Proof>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tested, setTested] = useState<ProbeReply>();
  const task = useRef<AbortController | null>(null);
  const cfg = profiles[chosen];
  const baidu = chosen === "baidu_general";
  const documentOperation = !!proof?.target;
  const pages = target?.targets.map((t) => t.page) ?? [];
  const box = target?.targets[0]?.bbox;
  const stale =
    target &&
    (!isV2(doc) ||
      doc.doc_id !== target.doc_id ||
      doc.base_revision !== target.base_revision ||
      (pages.length === 1 &&
        ((tool.view.angles[pages[0]] ?? 0) !== target.rotation ||
          (box && JSON.stringify(box) !== JSON.stringify(tool.session?.pick?.box)))));
  useEffect(
    () => () => {
      task.current?.abort();
    },
    [],
  );
  useEffect(
    () => () => {
      if (proof) URL.revokeObjectURL(proof.url);
    },
    [proof],
  );
  function change(update: Partial<OCRSettings>) {
    setError("");
    setTested(undefined);
    setProfiles({ ...profiles, [chosen]: { ...cfg, ...update, version: cfg.version + 1 } });
  }
  async function execute(action: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const ctrl = new AbortController();
    task.current = ctrl;
    setBusy(true);
    setError("");
    try {
      await action(ctrl.signal);
    } catch (e) {
      if (!ctrl.signal.aborted) setError(operationMessage(e, zh));
    } finally {
      setBusy(false);
      task.current = null;
    }
  }
  function review(range?: RangeRequest, tile = 0) {
    void execute(async (signal) => {
      remoteEndpoint(cfg);
      const result = await preview(range, tile, cfg, signal);
      setLoaded(false);
      setProof(result);
    });
  }
  function remember() {
    try {
      remoteEndpoint(cfg);
      save({ ...profiles, active: chosen });
      jobs.closeRemote();
    } catch (e) {
      setError(operationMessage(e, zh));
    }
  }
  function send() {
    if (!proof || stale || !loaded) return;
    void execute(async (signal) => {
      const now = proof.draft.consent.expires_at - 295 + (performance.now() - proof.started) / 1000;
      const call = confirmRemote(cfg, proof.draft, proof.target, true, now);
      if (!proof.target) {
        try {
          const reply = await postV2<ProbeReply>("/ocr/test", call, signal);
          setTested(reply);
        } finally {
          setProof(undefined);
        }
      } else {
        if (!target || !isV2(doc)) throw new Error("REVISION_CONFLICT");
        save({ ...profiles, active: chosen });
        jobs.closeRemote();
        await jobs.start(doc, pages, "force", target.rotation, box, call);
      }
    });
  }
  const service = baidu
    ? zh
      ? "百度智能云 · 标准含位置版"
      : "Baidu · Standard with locations"
    : "HTTP OCR v1";
  return (
    <ModalDialog
      open
      width="570px"
      onClose={jobs.closeRemote}
      title={
        proof
          ? documentOperation
            ? zh
              ? "确认发送范围"
              : "Confirm what to send"
            : zh
              ? "确认连接测试"
              : "Confirm connection test"
          : target
            ? zh
              ? "外部文字识别"
              : "External OCR"
            : zh
              ? "文字识别设置"
              : "OCR settings"
      }
      footer={
        <div className="modal-foot-actions">
          {proof ? (
            <>
              <button className="btn" onClick={jobs.closeRemote}>
                {busy ? (zh ? "关闭" : "Close") : zh ? "不发送" : "Don’t send"}
              </button>
              <button
                className="btn"
                disabled={busy}
                onClick={() => {
                  setProof(undefined);
                  setError("");
                }}
              >
                {zh ? "返回" : "Back"}
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || !loaded || !!stale || proof.draft.used}
                onClick={send}
              >
                {busy
                  ? zh
                    ? "请求中…"
                    : "Waiting…"
                  : documentOperation
                    ? zh
                      ? "确认发送并识别"
                      : "Send and recognize"
                    : zh
                      ? "发送测试图"
                      : "Send test image"}
              </button>
            </>
          ) : (
            <>
              <button className="btn" onClick={jobs.closeRemote}>
                {zh ? "取消" : "Cancel"}
              </button>
              <button className="btn" disabled={busy} onClick={() => review()}>
                {zh ? "测试连接" : "Test connection"}
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || !!stale}
                onClick={() => (target ? review(target) : remember())}
              >
                {target ? (zh ? "查看发送范围" : "Review image") : zh ? "本次使用" : "Use for this session"}
              </button>
            </>
          )}
        </div>
      }
    >
      <div className="ocr-config">
        {!proof ? (
          <>
            <p>
              {zh
                ? "导入时默认由本机 RapidOCR 识字。只有另外确认发送时，外部服务才会收到图片。"
                : "RapidOCR reads imports locally. An external service receives images only after separate approval."}
            </p>
            <label>
              {zh ? "外部服务" : "External service"}
              <select
                className="select-control"
                disabled={busy}
                value={chosen}
                onChange={(e) => {
                  setChosen(e.target.value as Provider);
                  setTested(undefined);
                  setError("");
                }}
              >
                <option value="http_v1">{zh ? "通用 HTTP" : "HTTP OCR v1"}</option>
                {jobs.providers.includes("baidu_general") && (
                  <option value="baidu_general">
                    {zh ? "百度智能云 · 直连待验证" : "Baidu · Live verification pending"}
                  </option>
                )}
              </select>
            </label>
            {baidu ? (
              <div className="ocr-warning">
                <strong>aip.baidubce.com</strong>
                <p>
                  {zh
                    ? "标准含位置版。已通过模拟协议测试，真实联调待验证。每次任务需另行鉴权。"
                    : "Standard with locations. Simulated tests only. Each operation authenticates separately."}
                </p>
              </div>
            ) : (
              <label>
                {zh ? "完整服务地址" : "Full endpoint"}
                <input
                  type="url"
                  className="modal-input"
                  spellCheck={false}
                  placeholder="https://ocr.example.org/v1/recognize"
                  autoComplete="off"
                  disabled={busy}
                  value={cfg.endpoint}
                  onChange={(e) => change({ endpoint: e.target.value })}
                />
                <small>
                  {zh
                    ? "使用 HTTPS。本机回环地址也可用 HTTP。"
                    : "Use HTTPS. Loopback services also accept HTTP."}
                </small>
              </label>
            )}
            <label>
              {baidu ? "OCR API Key" : zh ? "Bearer 密钥（可选）" : "Bearer token (optional)"}
              <input
                className="modal-input"
                type="password"
                autoComplete="new-password"
                disabled={busy}
                value={cfg.api_key}
                onChange={(e) => change({ api_key: e.target.value })}
              />
            </label>
            {baidu && (
              <label>
                OCR Secret Key
                <input
                  type="password"
                  autoComplete="new-password"
                  className="modal-input"
                  disabled={busy}
                  value={cfg.secret_key}
                  onChange={(e) => change({ secret_key: e.target.value })}
                />
              </label>
            )}
            <div className="ocr-pair">
              <label>
                {zh ? "识别语言" : "Language"}
                <select
                  className="select-control"
                  value={cfg.language}
                  disabled={busy}
                  onChange={(e) => change({ language: e.target.value as OCRSettings["language"] })}
                >
                  <option value="zh_en">{zh ? "中英混合" : "Chinese and English"}</option>
                  <option value="en">{zh ? "英文" : "English"}</option>
                </select>
              </label>
              <label>
                {zh ? "单次超时（秒）" : "Timeout (seconds)"}
                <input
                  type="number"
                  min="5"
                  max="120"
                  className="modal-input"
                  disabled={busy}
                  value={cfg.timeout_s || ""}
                  onChange={(e) => change({ timeout_s: Number(e.target.value) })}
                />
              </label>
            </div>
            <small>
              {zh
                ? "识别密钥与模型配置相互独立，仅保留在此页面内存中。刷新后清除。"
                : "OCR credentials are separate from model settings. They are cleared on reload."}
            </small>
            {tested && (
              <p className="ocr-ok" role="status">
                {zh
                  ? "测试成功，读到 " + tested.line_count + " 行，含坐标"
                  : "Connected · " + tested.line_count + " lines with positions"}
                {tested.has_scores ? (zh ? "及分数" : " and scores") : ""} · {tested.latency_ms} ms
              </p>
            )}
          </>
        ) : (
          <>
            <div>
              <strong>{service}</strong>
              <p>
                {proof.draft.consent.host} {proof.draft.local ? (zh ? "（本机回环）" : " (loopback)") : ""}
              </p>
            </div>
            <div className="ocr-proof">
              <img
                key={proof.url}
                alt={zh ? "将发送的实际图片" : "Actual image to be sent"}
                src={proof.url}
                onLoad={() => setLoaded(true)}
                onError={() => {
                  setError(zh ? "无法查看图片，已停止发送。" : "Cannot preview. Nothing was sent.");
                  setLoaded(false);
                }}
              />
            </div>
            {proof.tiles > 1 && (
              <div className="ocr-pager">
                <button
                  className="btn btn-sm"
                  disabled={!proof.tile || busy}
                  onClick={() => review(target, proof.tile - 1)}
                >
                  {zh ? "上一片" : "Previous tile"}
                </button>
                <span>
                  {proof.tile + 1} / {proof.tiles}
                </span>
                <button
                  className="btn btn-sm"
                  disabled={proof.tile + 1 >= proof.tiles || busy}
                  onClick={() => review(target, proof.tile + 1)}
                >
                  {zh ? "下一片" : "Next tile"}
                </button>
              </div>
            )}
            <div>
              <strong>
                {documentOperation ? doc?.filename : zh ? "只发送内置测试图" : "Built-in test image only"}
              </strong>
              <p>
                {documentOperation && (zh ? "第 " + proof.page + " 页 · " : "Page " + proof.page + " · ")}
                {proof.width} × {proof.height} px
                {documentOperation &&
                  (box
                    ? zh
                      ? " · 仅框选区域"
                      : " · Selection only"
                    : zh
                      ? " · 整页，共 " + pages.length + " 页"
                      : " · Full pages (" + pages.length + ")")}
                {documentOperation && !!target?.rotation && " · " + target.rotation + "°"}
              </p>
            </div>
            <p>
              {zh
                ? "最多发送 " + proof.tiles + " 张 PNG，共 " + proof.draft.consent.max_requests + " 次请求。"
                : "Up to " +
                  proof.tiles +
                  " PNG images and " +
                  proof.draft.consent.max_requests +
                  " requests. "}
              {zh
                ? "服务可能收费，取消无法撤回已经发送的图片或费用。"
                : "The service may charge you. Cancellation cannot recall images or fees."}
            </p>
          </>
        )}
        {stale && (
          <p className="grid-error" role="alert">
            {zh ? "原文或选区已变化，请重新选择。" : "The selection changed. Select it again."}
          </p>
        )}
        {error && (
          <p role="alert" className="grid-error">
            {error}
          </p>
        )}
      </div>
    </ModalDialog>
  );
}

export function OcrDialog(props: Props) {
  const [settings, setSettings] = useState<Settings>(() => ({
    http_v1: newSettings(),
    baidu_general: newSettings("baidu_general"),
  }));
  return props.jobs.remote && props.jobs.external ? (
    <Configure {...props} settings={settings} save={setSettings} />
  ) : null;
}
