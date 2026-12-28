# CiteGrid

Turn PDFs, scans and screenshots into Excel, CSV or JSON on your computer. Click a result to check the original, or select an area on the page to create fields and tables.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![PyPI](https://img.shields.io/pypi/v/citegrid.svg)](https://pypi.org/project/citegrid/)
[![Python >=3.10](https://img.shields.io/badge/Python-%3E%3D3.10-3776AB.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![GitHub Stars](https://img.shields.io/github/stars/djjdingjiao-droid/CiteGrid?style=social)](https://github.com/djjdingjiao-droid/CiteGrid)

[Live demo](https://djjdingjiao-droid.github.io/CiteGrid/) · [中文文档](./README_CN.md) · [Validation log](./docs/v03-validation.md)

**v0.3.0** adds local OCR for scans and images, region selection, multi-row tables and reusable batch extraction.

Run the packaged workbench with [uv](https://docs.astral.sh/uv/); Node.js is only needed when building from source:

```bash
uvx --from citegrid==0.3.0 citegrid
```

![CiteGrid invoice review](./docs/demo-preview.png)

*The v0.2 invoice example shows how to trace a field back to the source. In v0.3 you can also select a region on the page to fill a cell.*

## Local preview

In a built checkout, open `frontend/dist-demo/CiteGrid-offline.html` directly. It contains six sample PDFs, an order screenshot and preset results. No server is needed. Rebuild it with `cd frontend && npm run build:offline`. Use the local workbench below to process your own files.

![Practice screenshot with five orders](./frontend/public/demo/orders.png)

On the Apple Silicon Mac used for validation, the installed environment took about 390 MiB and grew to 404 MiB after first use. The first launch and first recognition job can each take tens of seconds. Keep the installed environment for offline work. A fresh installation needs the dependency packages.

## Run from source

Use Python 3.10 or later, [uv](https://docs.astral.sh/uv/) and Node.js 22.13 or later. Installation downloads dependencies, including the OCR models. Local inference works offline.

```bash
uv sync --frozen
(cd frontend && npm ci && npm run build)
uv run --frozen python scripts/sync_frontend.py --skip-build
uv run --frozen citegrid
```

The workbench starts on `http://127.0.0.1:8765` and tries the next port if it is busy. Set a starting port with `--port 8766` or suppress browser launch with `--no-browser`. Keep the loopback address. The local server has no sign-in requirement.

## Start with one screenshot

1. Choose **Import documents**, drop files on the workbench or paste an image with ⌘V / Ctrl+V outside text inputs. Each file starts as a separate document. Select and reorder images to create a combined copy while retaining the originals.
2. Leave recognition on **Auto**. CiteGrid uses native PDF text where available and runs local OCR on scans and image regions that lack a usable text layer. Blank pages, reading failures and partially readable pages have separate states. Re-read just a selection and compare the candidate before applying it.
3. Click **Select** and draw around an ID or amount. Review the text and fill a new or existing field. For a list, include its headers and choose the table action. Check the dividers, header, row start and stopping conditions. The preview shows the first three rows and the total count. Apply to use the full result.
4. Click a cell to locate its source. Equal amounts in separate rows have distinct locations. Adjust dividers, reread cells or correct them manually to resolve conflicts. Undo the latest change, save reusable rules and exchange templates as `.citegrid-schema.json`.
5. Choose **Apply to other documents**. Check the scope, preview one target and reuse that result when you run the batch. Retry failed files separately. Edits, manually linked sources and confirmed values are protected by default. Check the affected fields before forcing an update.

Try `frontend/public/demo/orders.png`. Expect five rows totaling 926.00. Row three has no quantity. Row four has quantity 20 and amount 399.00. Selection and fixed regions work without an API key or language model.

| Structure | Example | Output |
| --- | --- | --- |
| One record per document | Invoice, paper or résumé | Original single-row layout with String, Number, Date and List fields |
| One record per row | Orders or account activity | Filename, document ID and stable row ID per record |
| Main record and details | Order with line items | Two Excel sheets joined by document ID, or a nested array in JSON |

Limit exports to checked documents in the current template, verified documents or both. Citations are optional. CSV uses UTF-8 with a BOM. Import identifier columns as text to preserve leading zeros such as `0007`. Main amounts repeat in detail CSV rows. Count them only once per document. Partial exports require confirmation and omit ambiguous rows and unresolved cell values. Check the listed gaps before sharing a file.

## Privacy and recovery

- Supported inputs include PDF, PNG, JPEG, BMP, TIFF and static WebP. Multipage TIFFs stay together. Defaults are 50 MiB per file, 300 pages, 40 million pixels per frame and 50,000 pixels per edge. Change the upload limit with `CITEGRID_MAX_UPLOAD_MB`. See `/api/v2/capabilities` for the active limits.
- **Fixed regions** use the local text layer and your selection rules. **Smart extraction** and schema generation send the relevant text, positions and field requirements to your chosen model. Use Ollama with `http://localhost:11434/v1` and an installed model, or configure an OpenAI-compatible service. A remote provider may bill requests already sent even if you cancel.
- **External OCR** uses separate credentials. The HTTP adapter and Baidu adapter send approved PNG crops after confirmation. Connection tests use a generated image. OCR settings stay in page memory. Model profiles, including saved keys, use browser local storage. Use a trusted personal browser profile. See [OCR setup and protocol](./docs/ocr-http-v1.md) and [local OCR dependencies](./docs/ocr-dependencies.md).
- **Recovery** depends on the same browser profile, origin and port. Templates and preferences stay in the browser. Results, request receipts and undo data use IndexedDB. Originals are temporary and expire when the server stops. Download remaining results from the recovery notice after a restart. If a save fails or another tab writes first, download a copy before reloading. Check the receipt after a lost response before retrying a paid request.
- **Before rolling back**, keep your originals and export templates and reviewed results. Stop the new server, then use a separate directory and port for v0.2.0. The older client handles compatible single records and text PDFs only. Keep the v2 browser data so you can access remaining review copies on the original origin with the new client.

## Development and packaging

Run `uv run --frozen citegrid --no-browser` for the backend, then `cd frontend && npm run dev` in another terminal. Vite listens on port 5173 by default and proxies API requests to port 8765. For a different backend set `CITEGRID_DEV_API=http://127.0.0.1:8766`.

```bash
uv run --frozen pytest
(cd frontend && npm test && npm run typecheck && npm run build)
uv run --frozen python scripts/sync_frontend.py --skip-build
uv build --out-dir dist/v0.3.0
uvx --from ./dist/v0.3.0/citegrid-0.3.0-py3-none-any.whl citegrid --no-browser
```

The static demo uses sample images, positions and PDFs. Try region selection, review and CSV/JSON export in the browser. Run the local workbench for your own files and Excel exports. Build the demo separately from the Python package.

```bash
(cd frontend && VITE_DEMO_MODE=true npm run build -- --base=/CiteGrid/ --outDir=dist-demo/CiteGrid)
uv run --frozen python tests/serve_demo.py frontend/dist-demo/CiteGrid
```

Open `http://127.0.0.1:5175/CiteGrid/`. The [validation log](./docs/v03-validation.md) records test steps, sample limitations and outstanding live integrations.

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
