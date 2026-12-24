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
3. **免安装 Live Demo**：同一套前端预置 3 份脱敏示例文档，免费部署到 GitHub Pages，访客点 README 链接 3 秒就能上手体验。

---

## 三、功能规格（PRD）

### v0.1 MVP（核心闭环，2 周内上线发布）

| 模块 | 核心功能 | 验收标准 |
| :--- | :--- | :--- |
| **1. 文档导入与解析** | 拖拽上传单份/批量 PDF；默认 `PyMuPDF` 极速解析页面文本块与精确坐标 `[page, x0, y0, x1, y1]`；预留 `Docling` 引擎开关 | 10 页以内 PDF 本地解析耗时 < 1 秒，坐标精确对齐渲染页 |
| **2. Schema 字段配置** | 可视化增删字段（字段名、数据类型、提取说明）；内置 3 套模板：`电子发票`、`学术论文`、`个人简历` | 切换模板后无需配置即可直接发起提取 |
| **3. AI 提取与坐标溯源** | 兼容任意 OpenAI 格式接口（Ollama / DeepSeek / OpenAI / Gemini / Claude）；并发提取并基于 `block_id` 反查原坐标与置信度 | 返回结构化 JSON + 每字段出处页码与 `bbox`；低置信度自动标黄预警 |
| **4. 左图右表校对台** | 左侧 `pdf.js` 渲染 + SVG 高亮框层（支持缩放/翻页）；右侧支持切换「单文档表单」与「多文档汇总表」；双向点击联动、双击修正值、标记已核对 | 点击右侧任意单元格，左侧自动滚至对应页并居中高亮；点击左侧高亮框同步定位右侧字段 |
| **5. 导出与 Demo 模式** | 一键导出 `.xlsx` / `.csv` / `.json`（可选附出处页码）；前端内置离线静态示例模式用于 GitHub Pages | 导出的 Excel 可直接用 Excel/WPS 打开，中文无乱码 |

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
└── docs/
    ├── PRD.md               # 本文档
    └── demo-prototype.html  # 交互模拟原型
```

---

## 五、14 天 MVP 开发排期

| 阶段 | 天数 | 核心产出 | 里程碑验证 |
| :--- | :--- | :--- | :--- |
| **Phase 1：骨架与解析引擎** | Day 1–3 | 初始化 `uv` + FastAPI；实现 PDF 上传、`PyMuPDF` 坐标解析接口、导出接口 | 调接口传入测试发票 PDF，返回带 `block_id` 与归一化 `bbox` 的 JSON |
| **Phase 2：AI 溯源提取** | Day 4–6 | 接入 OpenAI 兼容 SDK；实现 Schema 驱动提取、`block_id -> bbox` 映射、3 套内置模板 | 本地实测 DeepSeek/Ollama 抽 3 张发票，准确命中原坐标 |
| **Phase 3：高颜值校对前端** | Day 7–11 | 搭建 React + Tailwind + `pdf.js`；实现双栏布局、SVG 高亮框双向联动、汇总表格编辑与导出 | 复刻 HTML 模拟原型的全部交互体验，视觉达到发布标准 |
| **Phase 4：打包与冷启动** | Day 12–14 | 前端打包内嵌至 Python wheel；验证 `uvx citegrid`；部署 GitHub Pages 在线 Demo；录制 15 秒 GIF、写双语 README、发 PyPI 与多社区首波推广 | GitHub 正式发布 v0.1.0 |

---

## 六、下一阶段开工接力指南（给新对话用）

你创建好本地文件夹（如 `citegrid/`）并把这份文档和 `citegrid-demo.html` 放进去后，可以在新对话中直接把工作区切到该目录，并发送下面这段指令无缝开写代码：

> 请阅读 `docs/PRD.md` 和 `docs/demo-prototype.html`。我们现在开始实施 **CiteGrid v0.1 的 Phase 1**：帮我初始化 `uv` Python 项目结构、FastAPI 后端骨架，并完成基于 `PyMuPDF` 的 PDF 上传与带 `block_id + bbox` 归一化坐标的解析接口及单元测试。
