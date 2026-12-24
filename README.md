# CiteGrid

Open-source, local-first PDF extraction workbench — extract structured Excel/CSV/JSON from PDFs with visual bounding-box verification.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![PyPI](https://img.shields.io/badge/PyPI-coming%20in%20v0.1.0-lightgrey.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![Python >=3.10](https://img.shields.io/badge/Python-%3E%3D3.10-3776AB.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![GitHub Stars](https://img.shields.io/github/stars/djjdingjiao-droid/CiteGrid?style=social)](https://github.com/djjdingjiao-droid/CiteGrid)

[Live Demo](https://djjdingjiao-droid.github.io/CiteGrid/) · [中文文档](./README_CN.md) · Quick run: `uvx citegrid`

<!-- TODO(Phase 4B): Replace static screenshot with 15s demo GIF (e.g. ./docs/demo.gif) -->
![CiteGrid Workbench Preview](./docs/demo-preview.png)

*Preview screenshot of the v0.1 offline demo (click a table cell → PDF jumps and highlights the source bounding box → edit a low-confidence field → export to Excel). 15s animated GIF coming in v0.1.0 release.*

## Why CiteGrid

- **Local-first & private**: Parses text-layer PDFs locally with `PyMuPDF` and binds to `127.0.0.1` by default. Files stay on your machine, and API keys are stored only in browser `localStorage` (never written to server disk).
- **Visual bounding-box verification**: Side-by-side `pdf.js` viewer and editable form/summary grid. Clicking a cell scrolls to the exact source page and highlights its bounding box; fields with confidence `< 0.80` or failing source-text checks are flagged for review.
- **Any OpenAI-compatible LLM**: Works with Ollama, DeepSeek, OpenAI, or any `/v1` OpenAI-compatible endpoint. Includes 3 built-in templates (`invoice`, `paper`, `resume`) and custom schemas (`String`, `Number`, `Date`, `List`).
- **One-line start, zero infra**: Frontend assets are bundled into the Python wheel. Run `uvx citegrid` on Python >= 3.10 with no Node.js, Docker, or database; export to `.xlsx`, `.csv` (UTF-8 BOM), or `.json`.

## Quick start

Requires Python >= 3.10 and [`uv`](https://docs.astral.sh/uv/).

```bash
# Once v0.1.0 is published to PyPI:
uvx citegrid

# Or run directly from the GitHub repo / local checkout:
uvx --from git+https://github.com/djjdingjiao-droid/CiteGrid citegrid
```

CLI options:

- `--host` (default `127.0.0.1`; prints a security warning if set to `0.0.0.0` or `::` since v0.1 has no auth)
- `--port` (default `8765`; auto-increments if already in use)
- `--no-browser` (start the server without opening a browser tab)

**Example Ollama setup** (in the UI model settings modal):

```text
Base URL: http://localhost:11434/v1
Model:    qwen2.5:14b
API Key:  (leave empty)
```

> **v0.1 scope**: Text-layer PDFs only (no OCR/scanned PDFs yet; pages without text return a `NO_TEXT_LAYER` warning). Session state is in-memory and cleared on restart.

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
| **CiteGrid (v0.1)** | Yes (MIT) | Yes (PyMuPDF + local/BYO LLM) | Yes (side-by-side PDF + table) | Free (BYO LLM or local Ollama) |
| **Cloud studios** (e.g., Reducto Studio, LlamaExtract) | No (`TODO: verify`) | Cloud-hosted (`TODO: verify` self-hosted tiers) | Yes (`TODO: verify` per tool) | Usage / subscription (`TODO: verify`) |
| **Parser libraries** (e.g., Docling, MinerU, PyMuPDF) | Yes | Yes | Library/CLI-first (`TODO: verify` official UIs) | Free (OSS) |

CiteGrid builds on deterministic parsers (PyMuPDF in v0.1; Docling planned in v0.2) to provide an interactive extraction and review layer.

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

- **v0.2 (planned)**: Drag-to-select PDF regions to backfill cells; nested line-item tables (e.g., invoice rows); Docling engine for scanned PDFs/OCR and complex tables; batch CLI (`citegrid extract ./pdfs -o out.xlsx`).
- **v1.0 (planned)**: Local SQLite workspace persistence with resume support; community schema template library; MCP Server mode for coding agents (Claude Code, Cursor).

## Contributing & License

Issues and pull requests are welcome at https://github.com/djjdingjiao-droid/CiteGrid.

Licensed under the [MIT License](./LICENSE).
