# CiteGrid — 开源项目立项书与 MVP 规划方案

> **一句话定位**：`Open-source, local-first alternative to Reducto Studio & LlamaExtract — extract structured Excel/JSON from PDFs with visual bounding-box verification.`  
> **中文定位**：本地隐私、开源免费的 PDF 批量结构化提取与“左图右表”高亮溯源校对台。

---

## 一、项目命名与仓库规划

经检索 GitHub 与 PyPI，推荐主名称 **零撞名、易拼读、含义精准**：

- **首选推荐：`CiteGrid`**（包名 / 命令：`citegrid`，文件夹名建议：`citegrid`）
  - **含义**：`Cite`（坐标溯源高亮引用） + `Grid`（结构化表格/电子表）。
  - **使用体验**：用户终端一行 `uvx citegrid` 即可启动，极其利落专业。
- **备选参考**：`PinPDF`（偏轻量工具感）、`CiteBox`（偏框选定位）。
- **Day 0 开工前必做**：在写第一行代码前，人工访问 PyPI（`pypi.org/project/citegrid/`）与 GitHub 核验是否撞名或存在连字符/大小写近似包名（PyPI 会拦截归一化重名），并提前建好仓库占位，避免发布前夕推倒改包名。

---

## 二、产品目标与 GitHub 增长策略

### 1. 解决什么核心痛点？
- **商业原版（Reducto Studio / LlamaExtract / 云端 OCR）**：按页收费贵，且合同、发票、简历、财报、内部文档不敢上传第三方云端。
- **现有开源工具（Docling 70k+ Star / MinerU / PyMuPDF）**：底层解析和坐标定位极强，但缺少一个**高颜值、开箱即用的“提取 + 视觉溯源校对”交互工作台**。

### 2. 核心目标用户
1. **AI / RAG / 数据开发者（GitHub 攒 Star 主力）**：调试文档提取质量、验证 LLM 幻觉、批量构造结构化数据集，直接承接 `Docling` 生态流量。
2. **业务/办公人群与小团队（刚需传播）**：财务批量抽发票对账、HR 批量抽简历建表、法务抽合同条款，要求数据 100% 不出本地。
3. **科研党 / 金融分析（小红书/知乎破圈）**：批量从数十篇 PDF 论文/研报中抽取方法、数据集与核心结论汇总成 Excel。

### 3. 冲 GitHub Trending 的 3 个产品级设计
1. **首屏 15 秒动图冲击力**：演示“点右边表格单元格 → 左边原 PDF 自动翻页并亮起坐标框 → 人工修正低置信度字段 → 一键导出 Excel”。
2. **零门槛 `uvx` 启动**：前端构建产物直接打包进 Python Wheel，用户不需要装 Node.js、Docker 或数据库，一行 `uvx citegrid` 秒开浏览器面板。
3. **免安装中英双语 Live Demo**：同一套前端预置中英文脱敏示例文档（英文 ArXiv 论文 / 英文 SaaS 账单 / 中文电子发票与简历），自动识别浏览器语言（海外访客默认英文 UI，国内默认中文 UI），免费部署到 GitHub Pages 并置顶 GitHub Star 按钮，访客点 README 链接 3 秒就能上手体验并顺手点 Star。

---

## 三、功能规格（PRD）

### v0.1 MVP（核心闭环，2 周内上线发布）

| 模块 | 核心功能 | 验收标准 |
| :--- | :--- | :--- |
| **1. 文档导入与解析** | 拖拽上传单份/批量 PDF；默认 `PyMuPDF` 极速解析页面文本行与精确归一化坐标 `[x0, y0, x1, y1]`（`page` 从 1 起）；预留 `Docling` 引擎开关（v0.1 仅 UI 占位，不装重依赖） | 10 页以内 PDF 本地解析耗时 < 1 秒，坐标精确对齐 `pdf.js` 渲染页 |
| **2. Schema 字段配置** | 可视化增删字段（字段名、数据类型、提取说明）；内置 3 套模板：`电子发票`、`学术论文`、`个人简历` | 切换模板后无需配置即可直接发起提取 |
| **3. AI 提取与坐标溯源** | 兼容任意 OpenAI 格式接口（Ollama / DeepSeek / OpenAI / Gemini / Claude）；并发提取并基于 `block_id` 反查原坐标与置信度 | 返回结构化 JSON + 每字段出处页码与 `bbox`；低置信度自动标黄预警 |
| **4. 左图右表校对台** | 左侧 `pdf.js` 渲染 + SVG 高亮框层（支持缩放/翻页）；右侧支持切换「单文档表单」与「多文档汇总表」；双向点击联动、双击修正值、标记已核对 | 点击右侧任意单元格，左侧自动滚至对应页并居中高亮；点击左侧高亮框同步定位右侧字段 |
| **5. 导出、双语与 Demo 模式** | 一键导出 `.xlsx` / `.csv` / `.json`（可选附出处页码）；轻量 `EN / 中文` 界面切换；前端内置离线静态示例模式用于 GitHub Pages | 导出的 Excel 可直接用 Excel/WPS 打开，中文无乱码；中英切换无漏翻 |

### v0.2 / v1.0 迭代路线图（写进 README，收到首批反馈后推进）
- **v0.2**：左侧 PDF 鼠标反向框选回填单元格；嵌套明细表（如发票商品行）提取；接入 `Docling` 扫描件/复杂表格模式；CLI 批处理命令 `citegrid extract ./pdfs -o out.xlsx`。
- **v1.0**：本地 SQLite 工作区持久化（支持大批量断点续传）；社区 Schema 模板库；MCP Server 模式供 Claude Code / Cursor 直接调用。

---

## 四、技术架构与核心数据流

### 核心溯源原理（为什么稳定且不靠大模型瞎编坐标？）

```mermaid
flowchart LR
    A["PDF 文档"] --> B["PyMuPDF / Docling 解析"]
    B --> C["带唯一 block_id 的文本块 + 精确坐标 bbox"]
    C --> D["LLM 结构化提取 (Pydantic JSON)"]
    D --> E["输出: 字段值 + 引用 block_id + 置信度"]
    E --> F["后端反查 block_id 对应 bbox 坐标"]
    F --> G["前端 pdf.js 渲染 + SVG 高亮联动校对"]
```

> [!TIP]
> **关键工程技巧**：大模型直接预测像素坐标极不准确；正确做法是先由确定性解析器切分文本块并分配 `B1, B2, ...`，只让模型返回 `value + source_block_ids`，再由后端精准映射回真实 PDF 坐标，准确率极高且跨模型通用。

### 推荐仓库目录结构

```text
citegrid/
├── pyproject.toml           # uv 包配置，声明 CLI 入口 citegrid
├── README.md                # 英文主文档（顶部带演示 GIF + Live Demo 链接）
├── README_CN.md             # 中文文档
├── LICENSE                  # MIT 开源协议
├── backend/
│   └── citegrid/
│       ├── cli.py           # 启动 FastAPI 并自动打开浏览器
│       ├── app.py           # API 路由（上传、解析、提取、导出）
│       ├── parser.py        # PyMuPDF / Docling 解析器与坐标提取
│       ├── extractor.py     # OpenAI 兼容模型调用 + block_id 溯源映射
│       ├── exporter.py      # Excel / CSV / JSON 导出
│       ├── schemas.py       # Pydantic 模型与内置预设模板
│       └── static/          # 前端构建后的静态产物（打包进 wheel）
├── frontend/                # React + Vite + Tailwind + pdf.js
│   ├── src/
│   │   ├── components/      # PdfViewer / HighlightOverlay / FieldForm / SummaryGrid
│   │   ├── data/demoData.ts # 离线 Demo 预置数据（供 GitHub Pages 使用）
│   │   └── App.tsx
│   └── package.json
├── scripts/
│   └── build_demo_data.py   # 生成脱敏示例 PDF → 跑解析器 → 导出 demoData.ts
└── docs/
    ├── citegrid-prd-and-plan.md  # 本文档（PRD + 接口契约 + 排期）
    └── citegrid-demo.html        # 交互模拟原型
```

---

## 四点五、核心 API 与数据契约（AI 开发强制对齐规范）

> [!IMPORTANT]
> 本节为前后端与分阶段开发的**唯一接口契约**。所有 Phase 的代码实现必须严格遵循以下坐标系、数据结构、API 路径与边界约束，禁止各阶段自行发明字段名或坐标格式。

### 1. 坐标系与文本切块规范
- **页码（`page`）**：统一为 **1-based** 整数（第 1 页为 `1`）。
- **归一化坐标（`bbox`）与 `CropBox`/旋转对齐**：统一为 4 元组 `[x0, y0, x1, y1]`，原点在页面**左上角**，数值范围为 `[0.0, 1.0]`（保留 4 位小数）。
  - **防偏移公式（必遵）**：许多学术论文（如 ArXiv PDF）带有非零起点的 `CropBox`（`page.rect.x0 != 0` 或 `y0 != 0`）或页面旋转（`page.rotation`）。PyMuPDF `page.get_text("dict")` 返回的坐标位于 `page.rect`（旋转后可视区域）坐标系内，归一化时**必须先减去 `page.rect.x0` 与 `page.rect.y0` 偏移量并截断到 `[0.0, 1.0]`**：
    `nx0 = round(min(1.0, max(0.0, (x0 - page.rect.x0) / page.rect.width)), 4)`（`ny0`, `nx1`, `ny1` 同理，不可直接写 `x0 / page.rect.width`）。
  - 解析响应中的 `pages[].width` / `height` 同样取旋转后可视尺寸 `page.rect.width` / `page.rect.height`，与前端 `pdf.js` 默认 `page.getViewport({ scale })` 完全对齐；叠加层按 `left = x0 * 100%`、`top = y0 * 100%`、`width = (x1 - x0) * 100%`、`height = (y1 - y0) * 100%` 渲染。
- **切块粒度（`block_id`）**：默认采用 PyMuPDF **行级（line）切分**（遍历 `page.get_text("dict")` 的 `blocks -> lines`，合并同行 `spans` 文本及外接矩形），按页码升序、视觉阅读顺序（`y0`, `x0`）分配全局唯一 ID：`B1, B2, ...`。过滤纯空白行。
- **同行判定容差**：排序时若两行 `y0` 差值 `< 0.003`（归一化坐标）视为同一视觉行，再按 `x0` 升序；不跨 PyMuPDF block 合并行（避免把表格不同列拼成一行）。
- **无文字层（扫描件）**：v0.1 不做 OCR。若某页解析出 0 个块，在响应 `warnings` 中追加 `{"code": "NO_TEXT_LAYER", "message": "第 N 页无文字层（可能是扫描件），v0.2 将支持 OCR", "pages": [N]}`；整份文档 0 块时照常返回 `200` + 空 `blocks`，由前端提示用户，不抛错。
- **`warnings` 结构**：解析与提取响应均带顶层 `warnings` 数组，元素统一为 `{ code, message, pages? }`，无警告时为 `[]`。

### 2. 核心 REST API 清单（v0.1 共 6 个接口）

| 方法与路径 | 职责 | 关键入参 / 出参约定 |
| :--- | :--- | :--- |
| `POST /api/documents` | 上传并解析单份 PDF（支持前端并发调用实现批量上传） | 入参：`multipart/form-data`（`file`）；出参：见下方「解析响应 JSON」；PDF 原文件暂存于服务端临时目录（`tempfile`），进程重启后清空 |
| `GET /api/documents/{doc_id}/file` | 获取原始 PDF 二进制流供 `pdf.js` 渲染 | 出参：`Content-Type: application/pdf`（不存在返回 `404`） |
| `DELETE /api/documents/{doc_id}` | 从当前会话移除文档并清理临时文件 | 出参：`{"deleted": true, "doc_id": "..."}` |
| `GET /api/templates` | 获取 3 套内置 Schema 模板 | 出参：见下方「内置模板响应 JSON」（含中英双语元数据，字段 `key` 严格对齐 `docs/citegrid-demo.html`） |
| `POST /api/extract` | 调用 OpenAI 兼容模型提取并完成 `block_id -> bbox` 溯源映射 | 入参：`{ doc_id, schema, llm_config }`；出参：见下方「提取响应 JSON」 |
| `POST /api/export` | **无状态导出**（前端将人工校对后的最终结果提交给后端生成文件） | 入参：`{ format: "xlsx"\|"csv"\|"json", include_citations: bool, verified_only: bool, schema, documents }`；出参：对应文件下载流 |

#### 解析响应 JSON（`POST /api/documents`）
```json
{
  "doc_id": "doc_8f3a1c2b",
  "filename": "INV-2026-0891_星云算力.pdf",
  "engine": "pymupdf",
  "parse_ms": 140,
  "page_count": 1,
  "warnings": [],
  "pages": [
    { "page": 1, "width": 595.0, "height": 842.0 }
  ],
  "blocks": [
    { "block_id": "B1", "page": 1, "text": "电子发票（普通发票）", "bbox": [0.0643, 0.0459, 0.4750, 0.1027] },
    { "block_id": "B2", "page": 1, "text": "发票号码：263120000008914521", "bbox": [0.5804, 0.0514, 0.9304, 0.0811] }
  ]
}
```

#### 内置模板响应 JSON（`GET /api/templates`）
```json
{
  "templates": [
    {
      "id": "invoice",
      "name": "电子发票",
      "name_en": "Invoice",
      "schema": [
        {
          "key": "invoice_no",
          "label": "发票号码",
          "label_en": "Invoice No.",
          "type": "String",
          "desc": "右上角 8-20 位数字发票编号",
          "desc_en": "8-20 digit invoice number or code"
        }
      ]
    }
  ]
}
```
- `templates` 固定返回 `invoice`、`paper`、`resume` 三项（数组顺序固定）；前端切换 `EN / 中文` 时，对未手动改名的内置字段按当前语言将 `label_en`/`desc_en`（或 `label`/`desc`）投影为当前激活 `SchemaField` 的 `label` 与 `desc` 再传给 `POST /api/extract` 与 `POST /api/export`。

#### 提取请求与响应 JSON（`POST /api/extract`）
```json
// Request
{
  "doc_id": "doc_8f3a1c2b",
  "schema": [
    { "key": "invoice_no", "label": "发票号码", "type": "String", "desc": "右上角 8-20 位数字发票编号" }
  ],
  "llm_config": {
    "base_url": "http://localhost:11434/v1",
    "model": "qwen2.5:14b",
    "api_key": ""
  }
}

// Response
{
  "doc_id": "doc_8f3a1c2b",
  "model": "qwen2.5:14b",
  "extract_ms": 1820,
  "warnings": [],
  "fields": {
    "invoice_no": {
      "value": "263120000008914521",
      "confidence": 0.99,
      "not_found": false,
      "needs_review": false,
      "warning": null,
      "citations": [
        { "page": 1, "block_id": "B2", "bbox": [0.5804, 0.0514, 0.9304, 0.0811] }
      ]
    },
    "order_ref": {
      "value": null,
      "confidence": 0.0,
      "not_found": true,
      "needs_review": false,
      "warning": null,
      "citations": []
    }
  }
}
```

#### 导出请求 JSON（`POST /api/export`）
```json
{
  "format": "xlsx",
  "lang": "zh",
  "include_citations": true,
  "verified_only": false,
  "schema": [
    { "key": "invoice_no", "label": "发票号码", "type": "String", "desc": "右上角 8-20 位数字发票编号" }
  ],
  "documents": [
    {
      "doc_id": "doc_8f3a1c2b",
      "filename": "INV-2026-0891_星云算力.pdf",
      "verified": true,
      "fields": {
        "invoice_no": {
          "value": "263120000008914521",
          "original_value": "263120000008914521",
          "edited": false,
          "confidence": 0.99,
          "needs_review": false,
          "citations": [
            { "page": 1, "block_id": "B2", "bbox": [0.5804, 0.0514, 0.9304, 0.0811] }
          ]
        }
      }
    }
  ]
}
```
- `verified_only = true` 时只导出 `verified = true` 的文档；`fields` 中缺失的 key 导出为空单元格。
- 表格列顺序（`lang` 可选，默认 `"zh"`）：`lang="zh"` 时为 `文件名` + 按 `schema` 顺序的各字段 `label`，`include_citations = true` 时每个字段后追加 `{label}_出处`（如 `P1`、跨页为 `P1;P3`）与 `{label}_置信度`；`lang="en"` 时对应为 `Filename`、`{label}_Source`、`{label}_Confidence`。
- `List` 值在 `.xlsx` / `.csv` 中用 `; ` 拼接，在 `.json` 中保持数组。

#### 统一错误响应
所有接口出错时统一返回（禁止各阶段自定义格式）：
```json
{ "error": { "code": "FILE_TOO_LARGE", "message": "文件超过 50 MB 上限" } }
```

| HTTP | `code` | 场景 |
| :--- | :--- | :--- |
| 400 | `INVALID_REQUEST` | 请求体校验失败（需注册异常处理器，把 FastAPI 默认的 422 校验错误改写成此格式） |
| 404 | `DOC_NOT_FOUND` | `doc_id` 不存在或已删除 |
| 413 | `FILE_TOO_LARGE` | 单文件超过上限（默认 50 MB，环境变量 `CITEGRID_MAX_UPLOAD_MB` 可调） |
| 415 | `UNSUPPORTED_FILE` | 不是 PDF（同时校验扩展名与 `%PDF` 文件头） |
| 422 | `PDF_PARSE_FAILED` | PDF 损坏或加密无法打开 |
| 502 | `LLM_UPSTREAM_ERROR` | 模型接口返回错误（`message` 中带上游状态码，如 401 Key 无效） |
| 504 | `LLM_TIMEOUT` | 模型调用超时（默认 120 秒） |

### 3. 提取兜底与内置模板约定
- **字段类型枚举**：仅支持 `String` / `Number` / `Date` / `List` 四种，`value` 格式约定如下（未找到时一律为 `null`）：
  - `String`：字符串；`Number`：JSON 数字（去掉千分位与货币符号，如 `12800.00` → `12800.0`）；`Date`：`YYYY-MM-DD` 字符串（只有年月时用 `YYYY-MM`）；`List`：`string[]`。
- **提示词中的文本块格式**：每块一行 `[B12|p3] 文本内容`，按 `block_id` 顺序拼接；要求模型对每个字段返回 `{ value, source_block_ids, confidence }`。
- **长文档截断**：拼接后的块文本超过 `60000` 字符（环境变量 `CITEGRID_MAX_PROMPT_CHARS` 可调）时，按页序截断到整页边界，并在响应 `warnings` 中追加 `{"code": "DOC_TRUNCATED", "message": "文档过长，仅提取了前 N 页"}`。v0.1 不做分段多轮提取。
- **置信度计算规则（不能只信模型自报）**：
  1. 取模型自报 `confidence`，截断到 `[0, 1]`；缺失或非法时按 `0.5` 处理。
  2. **原文校验**：`value` 非空时，把引用块文本拼接后与 `value` 做归一化比对（去空白与标点、忽略大小写）：
     - `String`（≤ 30 字）：要求子串命中；`Number`：要求数字序列命中；`Date`：要求原文中能找到对应的年、月、日数字；`List`：每一项分别校验，命中比例 < 100% 视为未命中。
     - 长文本 `String`（> 30 字，如方法摘要）属于模型概括，跳过子串校验。
  3. 校验未命中时，`confidence = min(confidence, 0.6)`。最终值用于下方 `< 0.80` 预警判定。
- **低置信度与异常兜底**：
  - `confidence < 0.80` 且非 `not_found` 时，后端自动置 `needs_review = true` 并生成中文提示 `warning`。
  - 支持**多块/跨页引用**（`citations` 恒为数组，可含 0 个、1 个或多个块）。
  - 若模型幻觉返回不存在的 `block_id`，后端静默丢弃无效 ID，不抛 `500`；若丢弃后 `citations` 为空且 `value` 非空，则强制置 `needs_review = true` 并提示“未命中原文坐标，请人工核对”。
  - 模型调用优先使用 Structured Outputs / `json_object` 模式；遇到不支持该参数的兼容接口/本地模型时，自动降级为提示词约束 + 正则/容错 JSON 解析。
- **3 套内置模板字段（与 `docs/citegrid-demo.html` 保持 100% 一致）**：
  - `invoice`（电子发票）：`invoice_no`(String), `issue_date`(Date), `buyer`(String), `seller`(String), `item_summary`(String), `order_ref`(String), `total_amount`(Number)
  - `paper`（学术论文）：`title`(String), `authors`(String), `method`(String), `dataset`(List), `key_result`(String)
  - `resume`（个人简历）：`candidate_name`(String), `target_role`(String), `years_exp`(String), `education`(String), `core_skills`(List), `highlight_project`(String), `expected_salary`(String)

### 4. 前端 TypeScript 类型契约（Phase 3 必须使用，禁止自造字段）

```ts
type Lang = "zh" | "en";
type FieldType = "String" | "Number" | "Date" | "List";
type BBox = [number, number, number, number]; // [x0,y0,x1,y1] 归一化，左上原点
interface SchemaField {
  key: string; label: string; type: FieldType; desc: string;
  label_en?: string; desc_en?: string; // 内置模板双语元数据（可选）
}
interface TemplatePreset { id: string; name: string; name_en: string; schema: SchemaField[] }
interface Block { block_id: string; page: number; text: string; bbox: BBox }
interface Citation { page: number; block_id: string; bbox: BBox }
interface Warning { code: string; message: string; pages?: number[] }

interface FieldResult {
  value: string | number | string[] | null;
  original_value: string | number | string[] | null; // AI 原始值，修改留痕用
  edited: boolean;                                   // value !== original_value
  confidence: number;
  not_found: boolean;
  needs_review: boolean;                             // 用户点“确认”后置 false
  warning: string | null;
  citations: Citation[];
}
type DocStatus = "parsing" | "parsed" | "extracting" | "extracted" | "error";
interface DocState {
  doc_id: string; filename: string; page_count: number;
  pages: { page: number; width: number; height: number }[];
  blocks: Block[]; warnings: Warning[];
  status: DocStatus; error?: string;
  fields: Record<string, FieldResult>;
  verified: boolean;
}
```
- 后端 `/api/extract` 响应里没有 `original_value`/`edited`，由前端在收到结果时初始化：`original_value = value`、`edited = false`。

### 5. LLM 提示词模板（`extractor.py` 必须按此实现，可微调措辞但不可改结构）

**System**：
```text
你是文档信息抽取引擎。用户会给出按行切分的文档文本块，每行格式为 [块ID|页码] 文本。
请根据字段定义抽取信息，只输出一个 JSON 对象，不要输出任何其他文字。
规则：
1. 只能使用文档中出现的内容，找不到就令 value 为 null、source_block_ids 为 []、confidence 为 0。
2. source_block_ids 只能填写文本中真实存在的块ID，不得编造；值由多行拼成时填多个。
3. Number 去掉千分位和货币符号；Date 用 YYYY-MM-DD（只有年月用 YYYY-MM）；List 返回字符串数组。
4. confidence 为 0~1 的小数，表示你对该值正确的把握。
```
**User**：
```text
## 字段定义
- invoice_no (String)：右上角 8-20 位数字发票编号
- ...（按 schema 逐条列出：key (type)：desc）

## 文档文本块
[B1|p1] 电子发票（普通发票）
[B2|p1] 发票号码：263120000008914521
...

## 输出格式
{"fields": {"<key>": {"value": ..., "source_block_ids": ["B2"], "confidence": 0.95}}}
必须包含所有 key。
```
- **OpenAI SDK 空 `api_key` 防崩（必遵）**：本地 Ollama 常传 `"api_key": ""`，而官方 `openai` Python SDK 在 `api_key=""` 且无环境变量 `OPENAI_API_KEY` 时会在初始化阶段直接抛 `OpenAIError`。后端构造客户端时必须按优先级兜底：
  `resolved_key = (llm_config.api_key or "").strip() or os.getenv("CITEGRID_API_KEY") or os.getenv("OPENAI_API_KEY") or "ollama"`（`base_url` 同理支持 `CITEGRID_BASE_URL` 兜底，默认 `http://localhost:11434/v1`）。
- 请求参数：`temperature=0`；优先 `response_format={"type":"json_object"}`，接口报错不支持时去掉重试一次；解析失败时用正则截取第一个 `{...}` 再解析，仍失败则返回 `502 LLM_UPSTREAM_ERROR`（message 含“模型返回非 JSON”）。

### 6. 批量提取与前端并发约定
- 前端对多份文档逐份调用 `POST /api/extract`（后端不提供批量接口），**并发上限 3**（队列实现，不引入额外库）。
- 单份失败不影响其他份：该文档 `status = "error"` 并显示 `error.message`，提供“重试”按钮；批量进度显示 `已完成 n / 总数`。
- 提供“取消”：用 `AbortController` 中断尚未完成的请求，已完成结果保留。
- 上传同理：并发上限 4，失败文档显示错误提示，不阻塞其余文档。

### 7. 轻量中英双语（i18n）与 GitHub 增长转化约定
- **零外部依赖实现**：不引入 `i18next` 等重型框架，前端仅维护单文件 `frontend/src/i18n.ts`（约 80–120 个固定 UI 词条的 `{ zh, en }` 字典 + 极简 `useI18n()` Hook）。
- **语言自动识别与切换**：顶栏主题按钮旁放置 `EN / 中文` 切换按钮，状态存入 `localStorage`（`citegrid_lang`）；首次打开无缓存时按 `navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en"` 自动选择（确保 Hacker News / Reddit 海外开发者打开 Live Demo 默认呈现纯正英文 UI，国内用户默认呈现中文 UI）。
- **错误与警告文案本地化**：前端优先按后端返回的标准化 `error.code` / `warnings[].code`（如 `FILE_TOO_LARGE`、`NO_TEXT_LAYER`、`DOC_TRUNCATED`）渲染当前语言提示，未知错误码回退显示后端 `message`；导出表格在英文模式下表头采用 `Filename`、`{label}_Source`、`{label}_Confidence`（可通过 `POST /api/export` 可选字段 `lang: "zh" | "en"` 控制，默认 `"zh"`）。
- **双语示例数据集 + 顶栏 Star 入口**：
  - 顶栏右侧常驻精简 GitHub 仓库链接/Star 按钮（尤其在 GitHub Pages 离线 Demo 模式下作为核心转化入口）。
  - `scripts/build_demo_data.py` 生成的预置示例需兼顾中英文真实文档（例如：`paper` 含英文双栏 ArXiv 论文 PDF、`invoice` 同时含英文 SaaS Invoice 与中文电子发票 PDF、`resume` 含中英文简历），让海内外访客一打开都能看懂核心价值。

### 8. 原型 `docs/citegrid-demo.html` 速查（避免整份读取）
- CSS 变量（深/浅主题配色、`--sidebar-width: 244px`、`--right-pane-ratio: 48%`）：第 10–65 行，**前端必须直接沿用这套变量名与色值**。
- 结构 HTML：顶栏 `header.topbar` ≈ 652；`aside#sidebar` ≈ 682；PDF 区 `section.pdf-pane` ≈ 720；右侧 `section#data-pane` ≈ 758；4 个弹窗 ≈ 799–940。
- 交互 JS：主题/视图/缩放 ≈ 1355–1467；选中文档与字段联动、修改留痕、通过并下一份 ≈ 1468–1638；上传与模拟提取 ≈ 1639–1736；渲染函数（侧栏、页面、bbox 层）≈ 1737 之后。
- 行号为大致位置，改动原型后以 `grep -n "function 名"` 为准（注意：原型静态数据中 `List` 字段演示值写成了逗号拼接字符串，正式前端必须遵循第 4 小节 TS 契约使用 `string[]`）。

### 9. v0.1 明确边界与打包防坑（Non-Goals，避免过度实现）
- **Python Wheel 静态产物打包防坑（必遵）**：仓库采用 `backend/citegrid/` 目录结构，且 `backend/citegrid/static/` 为前端构建产物（通常在 `.gitignore` 中忽略）。`hatchling` 默认会跳过 `.gitignore` 中的文件，因此 `pyproject.toml` **必须显式声明 `packages` 与 `artifacts`**，否则 `uv build` / `uvx --from . citegrid` 打出的包会丢失前端静态页面导致 `404`：
  ```toml
  [build-system]
  requires = ["hatchling"]
  build-backend = "hatchling.build"

  [tool.hatch.build.targets.wheel]
  packages = ["backend/citegrid"]
  artifacts = ["backend/citegrid/static/**"]
  ```
- **不安装 `docling` 依赖**：v0.1 后端仅依赖 `PyMuPDF`（保持 `uvx citegrid` 秒级轻量安装）；前端解析引擎下拉框保留 `Docling` 选项但标记禁用/提示 `v0.2 Coming Soon`。
- **不引入数据库**：v0.1 不接 SQLite，会话数据存内存 + 临时文件目录。
- **API Key 不落后端盘**：模型配置与 `api_key` 仅存于浏览器 `localStorage`，由前端随 `POST /api/extract` 传入（支持服务端环境变量兜底，但不写磁盘文件）。
- **导出格式细节**：`.xlsx` 使用 `openpyxl` 生成（冻结首行、低置信度单元格浅黄底色、可选附带出处与置信度列）；`.csv` 必须带 UTF-8 BOM（`\ufeff`）保证中文在 Excel 无乱码；`.json` 保留完整 `citations` 坐标数组。
- **默认只监听本机**：CLI 默认 `--host 127.0.0.1`；用户显式传 `--host 0.0.0.0` 时在终端打印安全警告（局域网可访问且无鉴权）。
- **开发联调**：Vite 开发服务器（`5173`）将 `/api` 代理到 `http://127.0.0.1:8765`；生产模式由 FastAPI 同源托管静态文件，后端默认不开 CORS。
- **工程基线**：Python `>= 3.10`；开源协议 **MIT**（仓库根目录放 `LICENSE`）；版本号遵循 SemVer，从 `0.1.0` 起。

---

## 五、14 天 MVP 开发排期

| 阶段 | 天数 | 核心产出（可执行清单） | 里程碑验证 |
| :--- | :--- | :--- | :--- |
| **Phase 1：骨架与解析引擎** | Day 1–3 | 0. 人工确认 PyPI / GitHub `citegrid` 未撞名并建仓<br>1. 初始化 `uv` + FastAPI 项目骨架（`pyproject.toml` 配好 `hatchling` 的 `packages` 与 `static/**` `artifacts`）<br>2. 实现 `POST /api/documents`（PyMuPDF 行级切块 + 含 `CropBox` 偏移修正的归一化 `bbox`）、`GET /api/documents/{doc_id}/file`、`DELETE /api/documents/{doc_id}`<br>3. 实现无状态 `POST /api/export`（`.xlsx` / `.csv` UTF-8 BOM / `.json`，支持 `lang` 中英表头）<br>4. 编写核心 `pytest` 单元测试（含脚本生成测试 PDF 及非零 `CropBox` 用例，无需外部依赖） | `pytest` 全绿；上传测试 PDF 返回符合契约的 `B1..Bn` 与 `[0,1]` 归一化 `bbox`；导出 `.xlsx/.csv/.json` 均能正常解析且中文无乱码 |
| **Phase 2：AI 溯源提取** | Day 4–6 | 1. 实现 `GET /api/templates`（3 套含中英双语元数据的内置模板，严格匹配契约 JSON）<br>2. 接入 OpenAI 兼容 SDK，实现动态 Schema 驱动的 `POST /api/extract`（含空 `api_key` 兜底 `"ollama"`、前端传 `llm_config`、JSON Mode 降级容错）<br>3. 实现 `source_block_ids -> citations[{page, block_id, bbox}]` 多块/跨页反查、原文校验置信度、低置信度预警（`< 0.80`）与无效 ID 兜底<br>4. 补充 Mock LLM 单元测试 + 本地实测脚本 | Mock 单测覆盖单块、多块、未找到、幻觉 ID 与空 `api_key` 兜底；本地实测 DeepSeek/Ollama 抽 3 份发票准确命中原坐标 |
| **Phase 3A：布局、双语底座与 PDF 高亮** | Day 7–8 | 1. 搭建 React + Vite + Tailwind + `pdf.js` 工程（配置 `/api` 代理）与零依赖 `src/i18n.ts`（`EN / 中文` 切换 + 顶栏 GitHub Star 入口），复刻 `docs/citegrid-demo.html` 整体布局与配色<br>2. 左侧可折叠文档队列（拖拽上传、删除、批量并发调用 `POST /api/documents`）<br>3. 中间多页 `pdf.js` 渲染 + SVG 高亮框层（缩放/适应宽度/翻页/仅当前框/Block 透视/引擎下拉框中 Docling 禁用占位） | 上传真实 PDF（含 ArXiv 论文）后能渲染全部页面，开启 Block 透视时所有 `bbox` 与文字精确重合；顶栏中英切换即时生效 |
| **Phase 3B：校对台与汇总表** | Day 9–10 | 1. 可拖拽分割线 + 右侧单文档校对（低置信度筛选、修改留痕 `original_value`/`edited`、标记已核对、快捷键 `⌘↵` 通过并下一份）<br>2. 多文档汇总表（吸顶表头 + 首列、双击内联编辑）<br>3. 双向联动：点字段 → 左侧滚到对应页并居中高亮；点高亮框 → 右侧定位字段 | 跑通“上传→提取→双向高亮联动→修改核对”闭环 |
| **Phase 3C：弹窗、导出与双语离线 Demo** | Day 11 | 1. 4 个弹窗（Schema 编辑器、模型配置 + `localStorage`、导出配置、本地运行引导）与深浅主题切换；导出对接 `POST /api/export`<br>2. 编写 `scripts/build_demo_data.py`：生成中英双语脱敏示例 PDF（含英文 ArXiv 论文、英文 SaaS Invoice、中文发票与简历）放入 `frontend/public/demo/` → 调用 `parser.py` 解析 → 与预置提取结果一起导出为 `frontend/src/data/demoData.ts`（**禁止手写坐标**）<br>3. 实现 `VITE_DEMO_MODE=true` 离线模式（不请求后端，导出改为浏览器端生成 `.json` / `.csv`） | 全闭环含导出跑通；离线 Demo 模式下中英文示例的高亮框与 PDF 文字均精确对齐 |
| **Phase 4A：打包、CLI 与部署（工程）** | Day 12–13 | 1. 实现 `citegrid` CLI（支持 `--host`、`--port` 默认 `8765` 冲突自动顺延、`--no-browser`，启动 FastAPI 托管前端静态文件并自动打开浏览器）<br>2. 配置前端构建产物同步至 `backend/citegrid/static/` 并打入 Python Wheel；本地验证 `uvx --from . citegrid`<br>3. 编写 GitHub Actions 自动构建并部署离线 Demo 到 GitHub Pages；编写中英双语 `README.md` / `README_CN.md` | 本地执行 `uvx --from . citegrid` 一行启动完整服务且页面无 404；GitHub Pages 静态构建通过 |
| **Phase 4B：冷启动与发布（人工运营）** | Day 14 | 0. 发布前人工复核 GitHub / PyPI 是否撞名（AI 检索结果不可完全信任），确认 `LICENSE`、README 首屏 GIF 与 Live Demo 链接齐全<br>1. 实机录制 15 秒核心交互 GIF 并嵌入 README<br>2. 正式发布 PyPI 包（`uvx citegrid` 可公网拉取）与 GitHub Release `v0.1.0`<br>3. 首波推广：Hacker News 发 `Show HN`、Reddit（r/LocalLLaMA、r/selfhosted、r/MachineLearning）、V2EX、小红书、知乎；向 `awesome-llm`、`awesome-rag`、`awesome-selfhosted` 等清单提 PR；在 Docling / MinerU 社区讨论区分享集成案例 | GitHub 正式发布 `v0.1.0`，`uvx citegrid` 公网可用 |

---

## 六、下一阶段开工接力指南（给新对话用）

> [!NOTE]
> **每个 Phase（含 3A / 3B / 3C）单独开一个新对话**，避免上下文过长。进入后续阶段时，把下方指令里的阶段名和任务清单换成第五节对应行即可；`citegrid-demo.html` 较大（约 2600 行），前端阶段只需按需读取相关区段。

你可以在新对话中直接发送下面这段指令无缝开写代码：

> 请阅读 `docs/citegrid-prd-and-plan.md`（重点遵循第四点五节「核心 API 与数据契约」）并参考 `docs/citegrid-demo.html`。我们现在开始实施 **CiteGrid v0.1 的 Phase 1**：帮我初始化 `uv` Python 项目结构、FastAPI 后端骨架，实现基于 `PyMuPDF` 的行级解析与文档接口（`POST /api/documents`、`GET /api/documents/{doc_id}/file`、`DELETE /api/documents/{doc_id}`）、无状态导出接口（`POST /api/export`），并补齐 `pytest` 单元测试后运行验证。
