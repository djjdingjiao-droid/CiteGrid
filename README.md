# CiteGrid

Open-source, local-first PDF extraction workbench — extract structured Excel/CSV/JSON from PDFs with visual bounding-box verification.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![PyPI](https://img.shields.io/pypi/v/citegrid.svg)](https://pypi.org/project/citegrid/)
[![Python >=3.10](https://img.shields.io/badge/Python-%3E%3D3.10-3776AB.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![GitHub Stars](https://img.shields.io/github/stars/djjdingjiao-droid/CiteGrid?style=social)](https://github.com/djjdingjiao-droid/CiteGrid)

[Live Demo](https://djjdingjiao-droid.github.io/CiteGrid/) · [中文文档](./README_CN.md) · Quick run: `uvx citegrid`

<!-- TODO(Phase 4B): Replace static screenshot with 15s demo GIF (e.g. ./docs/demo.gif) -->
![CiteGrid Workbench Preview](./docs/demo-preview.png)

*Preview screenshot of the CiteGrid offline demo (click a table cell → PDF jumps and highlights the source bounding box → edit or inline-tune a field → export to Excel).*

## Why CiteGrid

- **Local-first & private**: Parses text-layer PDFs locally with `PyMuPDF` and binds to `127.0.0.1` by default. Extraction and sample-based schema generation send text to your selected endpoint. Use a local model for fully offline processing. Browser `localStorage` stores model profiles (including API keys) and session review snapshots.
- **Visual bounding-box verification**: Side-by-side `pdf.js` viewer and editable form/summary grid. Clicking a cell scrolls to the exact source page and highlights its bounding box; fields with confidence `< 0.80` or failing source-text checks are flagged for review.
- **AI schema generation & custom templates (v0.2)**: Auto-generate structured schemas from a sample PDF, a natural-language prompt, or both (`POST /api/schemas/generate`) with preview sample values. Create, rename, delete, and share custom templates via `.citegrid-schema.json` import/export alongside the 3 built-in templates (`invoice`, `paper`, `resume`).
- **Cross-document incremental sync & inline prompt tuning (v0.2)**: Schema edits automatically track field semantic fingerprints to detect missing or stale cells. Batch-sync all affected documents from the non-blocking banner or per-column Summary Grid menu (with concurrency cap, progress/cancel, failure isolation, and automatic protection of human-edited / verified cells), or click `Tune` directly on any review card to tweak a field's `desc`/`type`, immediately re-extract that cell, and sync the remaining documents in one click.
- **Any OpenAI-compatible LLM**: Works with Ollama, DeepSeek, OpenAI, Gemini, or any `/v1` OpenAI-compatible endpoint with multi-provider saved profiles and one-click connection testing.
- **One-line start, zero infra**: Frontend assets are bundled into the Python wheel. Run `uvx citegrid` on Python >= 3.10 with no Node.js, Docker, or database; export to `.xlsx`, `.csv` (UTF-8 BOM), or `.json`.

## Quick start

Requires Python >= 3.10 and [`uv`](https://docs.astral.sh/uv/).

```bash
uvx citegrid
```

CLI options:

- `--host` (default `127.0.0.1`; prints a security warning if set to `0.0.0.0` or `::` since v0.2 has no auth)
- `--port` (default `8765`; auto-increments if already in use)
- `--no-browser` (start the server without opening a browser tab)

**Example Ollama setup** (in the UI model settings modal):

```text
Base URL: http://localhost:11434/v1
Model:    qwen2.5:14b
API Key:  (leave empty)
```

> **v0.2 scope**: Text-layer PDFs only (no OCR/scanned PDFs yet; pages without text return a `NO_TEXT_LAYER` warning). Custom templates and model profiles persist in browser `localStorage`, while uploaded PDFs live in server memory/temp storage for the current session.

## How citations work

LLMs are unreliable at predicting pixel coordinates directly. CiteGrid first splits each PDF with `PyMuPDF` into line-level text blocks (`B1, B2, ...`) with deterministic normalized `[x0, y0, x1, y1]` bounding boxes. The LLM only returns field values, `source_block_ids`, and confidence scores; the backend maps valid block IDs back to exact coordinates and verifies extracted values against the cited text to flag likely hallucinations.

```mermaid
flowchart LR
    A["PDF Document"] --> B["PyMuPDF Line Parser"]
    B --> C["Blocks (B1..Bn) + Normalized BBox"]
    C --> D["LLM Structured Extraction (JSON)"]
    D --> E["Value + source_block_ids + Confidence"]
    E --> F["Backend BBox Lookup & Text Check"]
    F --> G["pdf.js Viewer + SVG Highlight Review"]
```

## Comparison

| Tool | Open source | Local-first | Visual verification UI | Pricing model |
| :--- | :--- | :--- | :--- | :--- |
| **CiteGrid (v0.2)** | Yes (MIT) | Yes (PyMuPDF + local/BYO LLM) | Yes (side-by-side PDF + table review + inline tuning) | Free (BYO LLM or local Ollama) |
| **Cloud studios** (e.g., Reducto Studio, LlamaExtract) | No (closed platform) | Cloud-first (self-hosting is Enterprise-only) | Yes (web studio with citations) | Usage / credit-based (free tier + paid/Enterprise) |
| **Parser libraries** (e.g., Docling, MinerU, PyMuPDF) | Yes | Yes | Conversion playgrounds (`docling-serve`, `mineru-gradio`); no spreadsheet review workbench | Free (OSS) |

CiteGrid builds on deterministic parsers (PyMuPDF in v0.2; Docling planned in v0.3) to provide an interactive extraction and review layer.

## Development & packaging

```bash
# 1. Run backend tests
uv run pytest

# 2. Build frontend & sync static assets into backend/citegrid/static/
python scripts/sync_frontend.py

# 3. Build wheel & verify local uvx launch
uv build --wheel
uvx --from . citegrid
```

For frontend hot-reload during development, start FastAPI (`uv run citegrid --no-browser`) and Vite (`cd frontend && npm run dev`; `/api` proxies to `http://127.0.0.1:8765`).

To build the offline GitHub Pages demo locally:

```bash
cd frontend && VITE_DEMO_MODE=true npx vite build --base=/CiteGrid/
```

## Roadmap

- **v0.2 (shipped)**: AI schema generation from sample PDF + prompt; independent custom template management with `.citegrid-schema.json` import/export; cross-document incremental batch sync & Stale change detection with human-edit protection; inline field prompt tuning (`Tune`) & instant re-extraction in the review pane.
- **v0.3 (planned)**: Drag-to-select PDF regions to backfill cells; nested line-item tables (e.g., invoice rows); Docling engine for scanned PDFs/OCR and complex tables; batch CLI (`citegrid extract ./pdfs -o out.xlsx`).
- **v1.0 (planned)**: Local SQLite workspace persistence with resume support; community schema template library; MCP Server mode for coding agents (Claude Code, Cursor).

## Star History

<a href="https://www.star-history.com/#djjdingjiao-droid/CiteGrid&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date" />
  </picture>
</a>

## Contributing & License

Issues and pull requests are welcome at https://github.com/djjdingjiao-droid/CiteGrid.

Licensed under the [MIT License](./LICENSE).
