# CiteGrid v0.1 Launch Copy

> All copy below strictly reflects v0.1 scope (`PyMuPDF` text-layer parsing, side-by-side `pdf.js` bounding-box verification, OpenAI-compatible LLMs, `.xlsx`/`.csv`/`.json` export, `uvx citegrid`). Unconfirmed links and assets use `<REPO_URL>`, `<LIVE_DEMO_URL>`, and `<DEMO_GIF>` placeholders.

---

## 1. Show HN

### Title Options
1. `Show HN: CiteGrid – Local-first PDF structured extraction with bounding-box verification`
2. `Show HN: CiteGrid – Extract PDFs to Excel/JSON locally with visual source citations`

### Body (≤ 250 words)

Hi HN,

I built CiteGrid, an open-source, local-first workbench for extracting structured data (Excel/CSV/JSON) from PDFs with side-by-side bounding-box verification.

Repo: `<REPO_URL>`
Live demo (static, preloaded samples): `<LIVE_DEMO_URL>`

I often need to pull fields out of batches of invoices, papers, and resumes. Cloud tools work well, but I didn't want to send private PDFs to third-party servers. Meanwhile, open-source parsers like PyMuPDF and Docling handle layout well, yet still leave you building a review UI to verify LLM output.

How it works: instead of asking an LLM to guess pixel coordinates, CiteGrid splits each PDF locally with PyMuPDF into line-level blocks (`B1, B2, ...`) with normalized bounding boxes. The model only returns field values, `source_block_ids`, and a confidence score via any OpenAI-compatible API (Ollama, DeepSeek, OpenAI). The backend maps valid IDs back to coordinates and verifies extracted values against the cited text—anything under 0.80 confidence or unmatched is flagged in a `pdf.js` review pane.

The frontend is bundled into the Python wheel, so `uvx citegrid` runs locally with no Node.js, Docker, or database; API keys stay in browser `localStorage`.

v0.1 limits: text-layer PDFs only (no OCR/scanned PDFs yet), no nested line-item tables, and in-memory sessions only. Docling/OCR and SQLite are planned.

Feedback welcome:
1. Which layouts break first without OCR or line-item tables?
2. How reliable is `block_id` grounding on your local Ollama models?

---

## 2. Reddit

### A. r/LocalLLaMA (Focus: local models & reliable coordinate grounding)

#### Title Options
1. `CiteGrid (MIT, OSS): Local PDF-to-Excel/JSON workbench that grounds LLM outputs to PDF bounding boxes via block IDs (works with Ollama)`
2. `I built an open-source local PDF extraction & visual review UI for Ollama / OpenAI-compatible endpoints (CiteGrid v0.1)`

#### Body

Sharing an open-source project I've been working on: **CiteGrid** (MIT licensed, free).

- GitHub: `<REPO_URL>`
- Static Live Demo (preloaded samples, no backend): `<LIVE_DEMO_URL>`
- 15s demo GIF: `<DEMO_GIF>`

**Why I built it for local models**

Extracting structured fields from batches of PDFs with local models (Ollama, vLLM, etc.) is useful, but reviewing outputs is tedious—and asking LLMs to predict raw pixel coordinates directly is fragile.

CiteGrid takes a deterministic grounding approach:
1. `PyMuPDF` parses each PDF locally into line-level text blocks (`[B1|p1] ...`) with normalized `[x0, y0, x1, y1]` coordinates.
2. Your OpenAI-compatible endpoint only returns `{ value, source_block_ids, confidence }` per field (`temperature=0`). If the endpoint doesn't support `response_format={"type": "json_object"}`, it automatically falls back to prompt constraints + tolerant JSON extraction.
3. The backend looks up the real bounding boxes from valid `block_id`s, silently drops hallucinated IDs (flagging the field for manual review if no citation remains), and cross-checks values against the cited source text. Anything below `0.80` confidence gets highlighted yellow.
4. Click a table cell on the right → `pdf.js` jumps to the page and highlights the exact source box on the left. Export reviewed rows to `.xlsx`, `.csv`, or `.json`.

**Run locally**

```bash
uvx citegrid
```

In the model settings dialog, point it to e.g. `http://localhost:11434/v1` with a model like `qwen2.5:14b` (API key stays in browser `localStorage`, never written to disk).

**Honest v0.1 limitations**
- Text-layer PDFs only (no OCR / scanned PDFs yet; Docling is planned for v0.2).
- Long prompts are truncated at page boundaries above 60,000 chars (configurable via `CITEGRID_MAX_PROMPT_CHARS`; no multi-pass chunking yet).
- Flat schemas only (`String`, `Number`, `Date`, `List`)—nested line-item tables are planned for v0.2.
- In-memory sessions only (no SQLite persistence yet).

If you try it with your local Ollama/vLLM models, I'd love to hear which models follow the `source_block_ids` schema cleanly and where formatting breaks.

---

### B. r/selfhosted (Focus: privacy, zero-infra local hosting)

#### Title Options
1. `CiteGrid (MIT, OSS) – Local-first PDF structured extraction & visual verification UI, single-command start without Docker or DB`
2. `[Self-hosted / Local-first] CiteGrid: Open-source PDF-to-Excel/JSON workbench with bounding-box citations, zero cloud upload`

#### Body

Hi r/selfhosted, sharing a free, MIT-licensed open-source tool I built: **CiteGrid**.

- Source code: `<REPO_URL>`
- Browser-only Live Demo (static sample data): `<LIVE_DEMO_URL>`

**What it does**

CiteGrid lets you batch-upload PDFs (built-in templates for invoices, academic papers, and resumes, plus custom schemas), extract fields using any OpenAI-compatible LLM (including local Ollama so data never leaves your machine), verify every field side-by-side against highlighted bounding boxes in the original PDF, and export to `.xlsx`, `.csv` (UTF-8 BOM), or `.json`.

**Hosting & privacy notes**
- **One-line launch**: Frontend assets are bundled in the Python wheel—run `uvx citegrid` (Python >= 3.10). No Node.js, Docker, or external database required.
- **Local-only by default**: Listens on `127.0.0.1:8765` (auto-increments if occupied). Supports `--host`, `--port`, and `--no-browser`. Note: v0.1 has **no built-in authentication**; passing `--host 0.0.0.0` prints a LAN exposure warning, so put it behind a reverse proxy with auth if you expose it on a network.
- **Data handling**: Uploaded PDFs live in a temporary directory for the current session and are cleared on restart. LLM API keys are kept only in browser `localStorage` and are not written to server disk.

**Current v0.1 limitations**
- Text-layer PDFs only (no OCR/scanned PDFs yet; Docling integration is planned for v0.2).
- No database persistence yet (SQLite workspace persistence is planned for v1.0).
- No nested line-item tables yet (planned for v0.2).

Feedback on deployment ergonomics (e.g., whether a Dockerfile or SQLite persistence matters most to you) is welcome.

---

## 3. 中文社区文案

### A. V2EX（建议节点：分享创造）

#### 标题备选
1. `开源了一个本地优先的 PDF 批量结构化提取 + 左图右表溯源校对台：CiteGrid（uvx 一行启动）`
2. `CiteGrid v0.1：本地免费把 PDF 发票/简历/论文抽成 Excel，点单元格高亮原 PDF 坐标框`

#### 正文

做了一个开源（MIT）的本地 PDF 结构化提取工具 **CiteGrid**，核心解决两个问题：
1. 发票、简历、合同、研报这类文件不想上传第三方云端工具；
2. 用 PyMuPDF / Docling 这类库虽然能解析版面，但真要批量抽成 Excel 并人工复核大模型有没有幻觉，还是缺一个顺手的「左图右表」校对界面。

仓库地址：`<REPO_URL>`
免安装静态 Demo（内置 3 份脱敏示例）：`<LIVE_DEMO_URL>`

**核心实现**
- **坐标溯源不靠大模型瞎猜**：后端先用 `PyMuPDF` 在本地按行切分文本块并分配 `B1, B2...` 与归一化坐标 `[x0, y0, x1, y1]`；大模型只需输出字段值、引用的 `source_block_ids` 和置信度，再由后端反查真实坐标，并做原文文本校验。低于 `0.80` 置信度或未命中原文的字段自动标黄预警。
- **左图右表双向联动**：左侧 `pdf.js` 渲染 + SVG 高亮框层，右侧支持单文档表单和多文档汇总表切换。点右侧单元格，左侧自动跳页居中高亮；支持双击修改、保留 AI 原值留痕、一键导出 `.xlsx` / `.csv`（UTF-8 BOM）/ `.json`。
- **模型与隐私**：兼容任意 OpenAI 格式接口（Ollama / DeepSeek / OpenAI 等），API Key 只存浏览器 `localStorage`，不落服务端磁盘；默认仅监听 `127.0.0.1`。
- **一行启动**：前端静态产物打包进 Python Wheel，无需 Node.js、Docker 或数据库，Python >= 3.10 环境执行：
  ```bash
  uvx citegrid
  ```
- 内置 3 套预设模板（电子发票、学术论文、个人简历），也支持自定义 `String / Number / Date / List` 字段。

**v0.1 坦诚说清楚目前的边界**
- 目前只支持带文字层的 PDF，暂不支持扫描件 OCR（无文字层会提示 `NO_TEXT_LAYER`）；Docling 引擎和复杂表格/扫描件支持放在 v0.2。
- 暂不支持嵌套明细表（比如发票商品多行明细）和 PDF 鼠标反向框选回填，均在 v0.2 计划内。
- 会话数据目前存内存和临时目录，重启清空，SQLite 本地持久化在 v1.0 计划内。

欢迎大家试用提 issue，特别是本地 Ollama 模型的提取稳定性反馈，以及你最希望 v0.2 优先补哪一块能力。

---

### B. 知乎

#### 标题备选
1. `我开源了一个本地 PDF 批量抽表工具 CiteGrid：发票/论文/简历一键转 Excel，每个单元格都能高亮溯源原文`
2. `不想把发票、简历上传云端？用这个开源工具在本地批量把 PDF 抽成 Excel，还带坐标高亮校对`

#### 正文

日常处理大量 PDF 时，经常会遇到同一类重复劳动：
- **财务/行政**：批量把几十张电子发票的号码、日期、买卖方、金额汇总进 Excel 对账；
- **HR/招聘**：把一堆候选人简历里的姓名、年限、学历、核心技能整理成筛选表；
- **科研/分析**：从几十篇 PDF 论文中提取标题、方法、数据集和核心结论做文献综述表。

直接扔给大模型虽然能提取，但有两个绕不开的顾虑：一是隐私文档不敢传第三方云端，二是大模型一旦出现幻觉，要在几十页 PDF 里人工翻找核对非常耗时。

所以我开发并开源了 **CiteGrid**（MIT 协议，完全免费），定位是「本地优先的 PDF 批量结构化提取与左图右表高亮溯源校对台」。

- GitHub：`<REPO_URL>`
- 在线静态体验（无需安装，内置 3 份脱敏示例）：`<LIVE_DEMO_URL>`

**它怎么工作？**

1. **导入与本地解析**：拖拽上传单份或多份 PDF，后端用 `PyMuPDF` 在本地按行切分文本并记录精确坐标。
2. **自定义字段或套用模板**：内置「电子发票」「学术论文」「个人简历」3 套模板，也可自定义字段（支持文本、数字、日期、列表四种类型）。
3. **不靠大模型瞎猜坐标的溯源方案**：后端把带唯一编号（`B1, B2...`）的文本块发给任意 OpenAI 兼容接口（可接本地 Ollama 实现数据 100% 不出本机，也可接 DeepSeek / OpenAI 等），模型只返回字段值、引用的块编号和置信度，再由后端反查真实坐标并做原文比对校验。
4. **左图右表高效核对与导出**：点击右侧任意表格单元格，左侧 PDF 自动翻到对应页并高亮出处框；置信度低于 `0.80` 或未命中原文的字段自动标黄提醒。双击即可修正并保留修改记录，核对完一键导出 `.xlsx`（含低置信度标黄与可选出处列）、`.csv`（带 UTF-8 BOM，Excel 打开中文不乱码）或 `.json`。

**本地如何运行？**

只需要 Python >= 3.10 和 `uv`，无需安装 Node.js、Docker 或数据库，终端一行命令即可自动打开浏览器工作台：

```bash
uvx citegrid
```

模型 API Key 只保存在浏览器本地 `localStorage`，不写入后端磁盘；服务默认只监听 `127.0.0.1`。

**v0.1 当前边界与后续路线图**

为了先跑通轻量可用的闭环，v0.1 明确做了取舍：
- 仅支持带文字层的 PDF，暂不支持扫描件 OCR（图片型 PDF 会给出提示）；
- 暂不支持嵌套明细表（例如单张发票里的多行商品明细）和在 PDF 上反向框选回填；
- 当前会话保存在内存和临时目录中，尚未接入 SQLite 本地持久化。

后续计划：v0.2 优先补齐 Docling（扫描件 OCR 与复杂表格）、反向框选回填、嵌套明细表与命令行批处理；v1.0 推进本地 SQLite 工作区持久化与 MCP Server 模式。

如果你正好有批量整理 PDF 的需求，欢迎先点开在线 Demo 体验，或者在 GitHub 提 issue 告诉我们你最常处理的文档类型。

---

### C. 小红书

#### 标题备选
1. `开源免费｜本地把 PDF 发票/论文/简历批量抽成 Excel，点表格还能高亮定位原文`
2. `终于不用手动抄 PDF 了！本地运行的开源提取工具，数据不出电脑直接导 Excel`

#### 正文

整理几十份电子发票、简历或者 PDF 论文做汇总表，手动复制太费时间，传到在线网站又担心隐私泄露。

做了一个开源免费的本地工具 **CiteGrid**（MIT 协议），专门解决「PDF 批量提取 + 人工快速核对」：

1. **左图右表高亮溯源**：点右边表格里的任意一格，左边原 PDF 自动跳到对应页并框出原文出处，不用自己翻页找。
2. **低置信度自动预警**：提取把握低（< 0.80）或原文没对上的字段会自动标黄，双击就能改，还能标记「已核对」。
3. **开箱即用 3 套模板**：内置电子发票、学术论文、个人简历模板，也能自己增删字段。
4. **数据留在本地**：支持接本地 Ollama 模型（完全离线），也兼容 DeepSeek / OpenAI 等接口；API Key 只存在浏览器本地。
5. **一行命令启动**：装好 `uv` 和 Python 3.10+ 后，终端输入 `uvx citegrid` 就能在浏览器打开，核对完一键导出 Excel / CSV / JSON。

目前是 v0.1 版本，先说清楚限制：仅支持可选中文字的 PDF，扫描件 OCR、发票多行商品明细表和本地历史记录保存都在 v0.2 / v1.0 计划里。

项目地址：`<REPO_URL>`
免安装静态体验页：`<LIVE_DEMO_URL>`

#开源项目 #效率工具 #PDF转Excel #文献整理 #本地AI

#### 配图建议清单（需在 v0.1 实机运行后截取真实画面）
1. **图 1（封面首图，3:4 或 1:1）**：干净的深色/浅色工作台主界面实拍截图，左侧高亮发票或论文 PDF 中的关键字段框，右侧对应单元格处于选中态，顶部叠加简短标题「PDF 批量抽表 + 点击高亮溯源（本地开源免费）」。
2. **图 2（核心交互对比）**：放大小窗口展示「点击右侧单元格 → 左侧 PDF 跳页高亮对应文本块」的联动效果（建议用脱敏电子发票示例）。
3. **图 3（防幻觉核对体验）**：展示低置信度 `< 0.80` 标黄预警字段、双击修改并留痕（显示原值）、点击「已核对」的真实界面状态。
4. **图 4（多文档汇总表 + 导出成品）**：左侧多文档汇总表视图 + 右下角叠加用 Excel/WPS 打开导出的 `.xlsx` 文件截图（展示冻结首行、出处页码列与低置信度标黄，中文无乱码）。
5. **图 5（3 套模板 & 模型配置）**：拼接「电子发票 / 学术论文 / 个人简历」模板切换界面 + 模型设置弹窗（展示本地 Ollama `http://localhost:11434/v1` 配置）。
6. **图 6（极简上手卡）**：终端运行 `uvx citegrid` 的真实截图 + 一行文字说明 v0.1 适用范围（支持文字版 PDF，扫描件 OCR 在 v0.2 计划中）。

---

## 4. awesome-list PR Templates

> **Important before opening any PR**: Verify the target repository's `CONTRIBUTING.md`, exact section/category heading, alphabetical sorting rule, Markdown entry syntax, and eligibility requirements (some lists enforce minimum project age, commit activity, or self-hosting criteria). Replace all `<...>` placeholders and `TODO: verify` items first.

### A. `awesome-selfhosted`

**PR Description**

Add **CiteGrid** (`<REPO_URL>`), an open-source (MIT), local-first PDF structured extraction and visual verification workbench.

- Parses text-layer PDFs locally with `PyMuPDF` and connects to any OpenAI-compatible LLM endpoint (including local Ollama) to extract structured data with deterministic `block_id`-to-bounding-box citations.
- Bundles its web UI inside the Python package (`uvx citegrid`), binding to `127.0.0.1` by default with no external database required, and exports reviewed data to `.xlsx`, `.csv`, and `.json`.
- License: MIT; Language: Python (FastAPI) + TypeScript (React).

*(Note to maintainer: `TODO: verify` whether v0.1 meets `awesome-selfhosted` maturity and category criteria before submitting.)*

**Entry Line** (`TODO: verify exact awesome-selfhosted format, category, and badges`)

```markdown
- [CiteGrid](<REPO_URL>) - Local-first PDF structured extraction workbench with side-by-side bounding-box verification and Excel/CSV/JSON export. ([Demo](<LIVE_DEMO_URL>)) `MIT` `Python`
```

---

### B. `awesome-rag`

**PR Description**

Add **CiteGrid** (`<REPO_URL>`), an open-source (MIT) local workbench for structured PDF extraction with visual bounding-box citation verification.

- Useful for RAG/document-pipeline builders debugging extraction quality, verifying LLM grounding against source PDF coordinates (`PyMuPDF` line blocks → `source_block_ids` → normalized bounding boxes), and curating clean `.json`/`.csv`/`.xlsx` datasets locally via any OpenAI-compatible endpoint.

*(Note: `TODO: verify` exact target `awesome-rag` repository URL, category heading, and entry style before submitting.)*

**Entry Line** (`TODO: verify exact target repo format`)

```markdown
- [CiteGrid](<REPO_URL>) - Open-source, local-first PDF structured extraction workbench with deterministic `block_id` bounding-box citations and side-by-side visual review UI.
```

---

## 5. Launch Schedule & Operations Checklist

### Recommended Timing
- **Show HN**: Tuesday–Thursday, **08:30–10:30 AM US Eastern Time** (20:30–22:30 Beijing Time during EDT / 21:30–23:30 during EST). Stay online for at least 3–4 hours to answer comments quickly.
- **Reddit (`r/LocalLLaMA`, `r/selfhosted`)**: Stagger by 12–24 hours from Show HN (same Tue–Thu window, US morning ET) so you can respond thoughtfully to each community without splitting attention. Check each subreddit's self-promotion rules/flair before posting.
- **Chinese communities (V2EX / Zhihu / Xiaohongshu)**:
  - V2EX: Weekday 10:00–11:30 AM or 14:00–16:00 Beijing Time.
  - Zhihu & Xiaohongshu: Weekday 12:00–13:30 or 20:00–22:00 Beijing Time.
- **awesome-list PRs**: Submit after GitHub Release `v0.1.0`, README assets, and Live Demo are live and verified (and only if the list's eligibility rules are satisfied).

### Pre-Launch Checklist
- [ ] **Name collision check**: Manually re-verify GitHub repo name (`CiteGrid`) and PyPI package name (`citegrid`) are unclaimed/clear.
- [ ] **Repo completeness**: `LICENSE` (MIT), `README.md`, and `README_CN.md` exist with zero dead links or leftover `<...>` / `TODO: verify` placeholders.
- [ ] **Release & packaging**: GitHub Release `v0.1.0` published; PyPI package published and tested in a clean environment with `uvx citegrid` (no missing static files / 404s).
- [ ] **Demo assets**: 15s real screen-recorded GIF embedded in `README.md` (shows cell click → PDF jump & highlight → low-confidence edit → Excel export); `<LIVE_DEMO_URL>` publicly reachable on GitHub Pages with all 3 sanitized samples aligned accurately.
- [ ] **End-to-end sanity check**: Tested `.xlsx`, `.csv` (UTF-8 BOM), and `.json` exports, plus at least one local Ollama model and one cloud OpenAI-compatible model.

### First 24 Hours: Comment Reply Talking Points
- **"Why no OCR / scanned PDF support?"**
  Be direct: v0.1 intentionally ships only `PyMuPDF` so `uvx citegrid` installs fast with minimal dependencies; pages without a text layer surface a clear `NO_TEXT_LAYER` warning. `Docling` integration for OCR and complex tables is scoped for v0.2—invite them to share anonymized sample layouts in an issue.
- **"How is this different from Docling / MinerU / cloud studios?"**
  Avoid criticizing other tools. Frame it as complementary: parser libraries focus on extraction primitives and cloud studios fit teams comfortable with hosted pipelines; CiteGrid focuses on a zero-infra local UI that combines deterministic parsing, any OpenAI-compatible model, and side-by-side human verification—and plans to plug Docling in as an engine in v0.2.
- **"How do you handle LLM hallucinations or wrong coordinates?"**
  Explain the grounding loop: the LLM never predicts pixel coordinates; it only cites parser-generated `block_id`s. Invalid IDs are dropped safely without crashing, extracted values are checked against cited source text, and anything `< 0.80` confidence or without valid citations is flagged yellow for manual review.
- **"Does any data leave my machine?"**
  Be precise: PDF parsing and the UI run 100% locally (`127.0.0.1` by default), and API keys stay in browser `localStorage`. With local Ollama, zero data leaves the machine; with a cloud OpenAI-compatible API, only the extraction prompt is sent to the `base_url` configured by the user.
- **"What about long documents or invoice line-item tables?"**
  Confirm v0.1 truncates prompts past 60,000 chars at page boundaries with a `DOC_TRUNCATED` warning and supports flat schemas only; nested line-item tables are planned for v0.2, and ask for real schema examples to guide design.
