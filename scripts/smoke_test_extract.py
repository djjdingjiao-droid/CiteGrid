"""Local smoke-test script for Phase 2 real LLM extraction (DeepSeek / OpenAI / Ollama).

Usage examples:
  # 1) DeepSeek (auto-generates 3 sample invoice PDFs if --pdf is omitted)
  export CITEGRID_API_KEY="sk-your-deepseek-key"
  uv run python scripts/smoke_test_extract.py --provider deepseek

  # 2) OpenAI
  export CITEGRID_API_KEY="sk-your-openai-key"
  uv run python scripts/smoke_test_extract.py --provider openai

  # 3) Test your own PDF(s) with any built-in template (invoice / paper / resume) and export Excel
  export CITEGRID_API_KEY="sk-your-key"
  uv run python scripts/smoke_test_extract.py --provider deepseek --template paper --pdf ./my_paper.pdf --out ./result.xlsx
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys

from fastapi.testclient import TestClient
import pymupdf

from citegrid.app import create_app

PROVIDER_PRESETS: dict[str, tuple[str, str]] = {
    "deepseek": ("https://api.deepseek.com/v1", "deepseek-chat"),
    "openai": ("https://api.openai.com/v1", "gpt-4o-mini"),
    "ollama": ("http://localhost:11434/v1", "qwen2.5:14b"),
}


def _build_demo_invoice_pdfs() -> list[tuple[str, bytes]]:
    """Generate 3 realistic Chinese e-invoice PDFs matching the PRD Phase 2 milestone."""
    samples = [
        (
            "INV-2026-0891_星云算力.pdf",
            [
                (38, 55, 16, "电子发票（普通发票）"),
                (330, 55, 11, "发票号码：263120000008914521"),
                (330, 78, 11, "开票日期：2026-11-18"),
                (38, 125, 11, "购买方名称：杭州极简创新网络有限公司"),
                (300, 125, 11, "销售方名称：上海星云智算科技有限公司"),
                (38, 185, 11, "项目名称：*信息技术服务* GPU 集群推理算力月结包"),
                (38, 235, 12, "价税合计（小写）：¥12,880.00"),
                (38, 285, 10, "备注：订单号 #CLD-99201"),
            ],
        ),
        (
            "INV-2026-0904_飞羽办公.pdf",
            [
                (38, 55, 16, "电子发票（增值税专用发票）"),
                (330, 55, 11, "发票号码：261100000009041187"),
                (330, 78, 11, "开票日期：2026-11-24"),
                (38, 125, 11, "购买方名称：杭州极简创新网络有限公司"),
                (300, 125, 11, "销售方名称：北京飞羽数字办公有限公司"),
                (38, 185, 11, "项目名称：*软件服务* 企业团队协作年费订阅（15席）"),
                (38, 235, 12, "价税合计（小写）：¥4,800.00"),
                (38, 285, 10, "备注：合同编号 FY-2026-Q4"),
            ],
        ),
        (
            "INV-2026-1022_速途差旅.pdf",
            [
                (38, 55, 16, "电子发票（普通发票）"),
                (330, 55, 11, "发票号码：264403000010227730"),
                (330, 78, 11, "开票日期：2026-12-03"),
                (38, 125, 11, "购买方名称：杭州极简创新网络有限公司"),
                (300, 125, 11, "销售方名称：深圳速途商旅服务股份有限公司"),
                (38, 185, 11, "项目名称：*经纪代理服务* 上海-深圳往返机票及酒店代订"),
                (38, 235, 12, "价税合计（小写）：¥3,380.00"),
                (38, 285, 10, "备注：差旅平台自动开具"),
            ],
        ),
    ]

    outputs: list[tuple[str, bytes]] = []
    for filename, lines in samples:
        doc = pymupdf.open()
        page = doc.new_page(width=595, height=842)
        for x, y, size, text in lines:
            page.insert_text((x, y), text, fontname="china-ss", fontsize=size)
        outputs.append((filename, doc.tobytes()))
        doc.close()
    return outputs


def main() -> int:
    parser = argparse.ArgumentParser(description="Run real LLM extraction smoke test for CiteGrid Phase 2.")
    parser.add_argument(
        "--provider",
        choices=["deepseek", "openai", "ollama"],
        default="deepseek",
        help="Preset LLM provider (default: deepseek)",
    )
    parser.add_argument("--base-url", default="", help="Override OpenAI-compatible base_url")
    parser.add_argument("--model", default="", help="Override model name")
    parser.add_argument(
        "--template",
        choices=["invoice", "paper", "resume"],
        default="invoice",
        help="Built-in schema template to extract (default: invoice)",
    )
    parser.add_argument(
        "--pdf",
        nargs="*",
        help="Path(s) to local PDF files. If omitted, 3 sample Chinese e-invoice PDFs are auto-generated.",
    )
    parser.add_argument(
        "--out",
        default="",
        help="Optional path to save exported Excel (.xlsx), e.g. ./smoke_out.xlsx",
    )
    args = parser.parse_args()

    preset_url, preset_model = PROVIDER_PRESETS[args.provider]
    base_url = args.base_url.strip() or os.getenv("CITEGRID_BASE_URL", "").strip() or preset_url
    model = args.model.strip() or preset_model
    api_key = os.getenv("CITEGRID_API_KEY", "").strip() or os.getenv("OPENAI_API_KEY", "").strip()

    if args.provider != "ollama" and not api_key:
        print(
            f"❌ 未检测到 API Key！请先在终端设置环境变量后再运行：\n"
            f'   export CITEGRID_API_KEY="sk-你的Key"\n'
            f"   uv run python scripts/smoke_test_extract.py --provider {args.provider}",
            file=sys.stderr,
        )
        return 1

    if args.pdf:
        pdf_inputs: list[tuple[str, bytes]] = []
        for raw_path in args.pdf:
            p = Path(raw_path).expanduser().resolve()
            if not p.is_file():
                print(f"❌ 找不到 PDF 文件：{p}", file=sys.stderr)
                return 1
            pdf_inputs.append((p.name, p.read_bytes()))
    else:
        pdf_inputs = _build_demo_invoice_pdfs()

    print(f"🚀 模型配置: provider={args.provider} | base_url={base_url} | model={model} | template={args.template}")
    print(f"📄 待测试文档数: {len(pdf_inputs)} 份\n" + "=" * 76)

    app = create_app()
    export_docs = []

    with TestClient(app) as client:
        templates = client.get("/api/templates").json()["templates"]
        selected_tpl = next(t for t in templates if t["id"] == args.template)
        schema = selected_tpl["schema"]

        for filename, pdf_bytes in pdf_inputs:
            up_resp = client.post(
                "/api/documents",
                files={"file": (filename, pdf_bytes, "application/pdf")},
            )
            if up_resp.status_code != 200:
                print(f"❌ [{filename}] 解析失败 ({up_resp.status_code}): {up_resp.json()}")
                continue

            parsed = up_resp.json()
            doc_id = parsed["doc_id"]
            block_text_map = {b["block_id"]: b["text"] for b in parsed["blocks"]}
            print(
                f"\n📑 {filename} ({doc_id}) — 共 {parsed['page_count']} 页，"
                f"切出 {len(parsed['blocks'])} 个文本块（解析耗时 {parsed['parse_ms']} ms）"
            )

            ext_resp = client.post(
                "/api/extract",
                json={
                    "doc_id": doc_id,
                    "schema": schema,
                    "llm_config": {
                        "base_url": base_url,
                        "model": model,
                        "api_key": api_key,
                    },
                },
            )
            if ext_resp.status_code != 200:
                print(f"  ❌ 提取失败 ({ext_resp.status_code}): {ext_resp.json()}")
                continue

            extracted = ext_resp.json()
            print(f"  ✅ AI 提取完成（耗时 {extracted['extract_ms']} ms）:")
            if extracted["warnings"]:
                print(f"  ⚠️ 文档级警告: {extracted['warnings']}")

            export_fields = {}
            for field_def in schema:
                key = field_def["key"]
                label = field_def["label"]
                f_res = extracted["fields"][key]
                cites = f_res["citations"]
                cite_desc = (
                    ", ".join(
                        f"{c['block_id']}@P{c['page']}{c['bbox']} -> 「{block_text_map.get(c['block_id'], '')}」"
                        for c in cites
                    )
                    if cites
                    else "无坐标引用"
                )
                flag = "⚠️需核对" if f_res["needs_review"] else ("➖未找到" if f_res["not_found"] else "🟢通过")
                print(f"    • {label} ({key}): {f_res['value']!r} | 置信度={f_res['confidence']} | {flag}")
                print(f"      ↳ 溯源: {cite_desc}")
                if f_res["warning"]:
                    print(f"      ↳ 提示: {f_res['warning']}")

                export_fields[key] = {
                    **f_res,
                    "original_value": f_res["value"],
                    "edited": False,
                }

            export_docs.append(
                {
                    "doc_id": doc_id,
                    "filename": filename,
                    "verified": False,
                    "fields": export_fields,
                }
            )

        if args.out and export_docs:
            out_path = Path(args.out).expanduser().resolve()
            exp_resp = client.post(
                "/api/export",
                json={
                    "format": "xlsx",
                    "lang": "zh",
                    "include_citations": True,
                    "verified_only": False,
                    "schema": schema,
                    "documents": export_docs,
                },
            )
            if exp_resp.status_code == 200:
                out_path.write_bytes(exp_resp.content)
                print(f"\n📊 已导出含出处与置信度的 Excel 表格：{out_path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
