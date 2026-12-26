# CiteGrid

开源、本地优先的 PDF 结构化提取与「左图右表」高亮溯源校对台 —— 一键导出结构化 Excel / CSV / JSON。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![PyPI](https://img.shields.io/pypi/v/citegrid.svg)](https://pypi.org/project/citegrid/)
[![Python >=3.10](https://img.shields.io/badge/Python-%3E%3D3.10-3776AB.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![GitHub Stars](https://img.shields.io/github/stars/djjdingjiao-droid/CiteGrid?style=social)](https://github.com/djjdingjiao-droid/CiteGrid)

[在线 Demo](https://djjdingjiao-droid.github.io/CiteGrid/) · [English](./README.md) · 一行启动：`uvx citegrid`

<!-- TODO(Phase 4B): 录制 15 秒演示 GIF（如 ./docs/demo.gif）后替换此静态预览图 -->
![CiteGrid 工作台预览](./docs/demo-preview.png)

*CiteGrid 离线 Demo 实机截图（点击右侧表格单元格 → 左侧 PDF 自动翻页并高亮原文坐标框 → 修正或原地微调字段 → 导出 Excel）。*

## 为什么选择 CiteGrid

- **本地优先、隐私可控**：使用 `PyMuPDF` 在本地解析文字层 PDF，默认仅监听 `127.0.0.1`。PDF 在本机解析。提取或基于样本生成字段时，文档文本会发送至所选模型接口。需要全程离线时，请使用本机模型。浏览器 `localStorage` 会保存模型档案（含 API Key）及会话校对快照。
- **可视化坐标溯源校对**：左侧 `pdf.js` 原文渲染与右侧表单/汇总表联动。点击单元格自动滚动到对应页并居中高亮出处框；置信度 `< 0.80` 或未通过原文校验的字段自动标黄预警。
- **AI 自动建表与独立自定义模板（v0.2）**：支持「样本 PDF + 自然语言需求」二合一自动生成字段草稿与样本预览值（`POST /api/schemas/generate`）；突破内置 3 套模板（`电子发票`、`学术论文`、`个人简历`）限制，支持新建、重命名、删除自定义模板及 `.citegrid-schema.json` 单套导入导出。
- **跨文档批量增量补提与原地微调重抽（v0.2）**：改表后基于字段语义指纹自动识别未提取与「定义已变更（Stale）」单元格，支持顶部确认条一键批量补提与汇总表列头整列补提/重提（并发上限 3、进度条与取消、单份失败隔离重试），默认跳过人工修改单元格并保护 `✓ 已核对` 状态；在字段校对行右上角点击 `调说明` 即可原地修改 `desc`/`type` 并立即重抽当前格，一键同步重提同模板其余文档。
- **兼容任意 OpenAI 格式接口**：支持 Ollama、DeepSeek、OpenAI、Gemini 及任意 `/v1` OpenAI 兼容端点，支持多模型档案切换与一键连通性测试。
- **一行启动、零基础设施**：前端构建产物直接打入 Python Wheel，Python >= 3.10 环境执行 `uvx citegrid` 即可启动，无需 Node.js、Docker 或数据库；支持导出 `.xlsx`、`.csv`（UTF-8 BOM）与 `.json`。

## 快速开始

环境要求：Python >= 3.10 与 [`uv`](https://docs.astral.sh/uv/)。

```bash
uvx citegrid
```

CLI 参数：

- `--host`：默认 `127.0.0.1`（由于 v0.2 无鉴权，显式设置为 `0.0.0.0` 或 `::` 时会在终端打印安全警告）
- `--port`：默认 `8765`（端口被占用时自动顺延）
- `--no-browser`：仅启动服务，不自动打开浏览器

**Ollama 配置示例**（在界面右上角模型设置弹窗中填写）：

```text
Base URL: http://localhost:11434/v1
Model:    qwen2.5:14b
API Key:  （留空即可）
```

> **v0.2 范围说明**：仅支持带文字层的 PDF，暂不支持扫描件 OCR（无文字层页面会返回 `NO_TEXT_LAYER` 警告）。自定义模板与模型档案持久化于浏览器 `localStorage`，已上传 PDF 保存在当前会话的内存与临时目录中。

## 溯源原理

直接让大模型预测像素坐标往往很不稳定。CiteGrid 先通过 `PyMuPDF` 在本地按行切分文本块（`B1, B2, ...`），记录确定性的归一化 `[x0, y0, x1, y1]` 坐标；大模型仅输出字段值、`source_block_ids` 与置信度；后端再将有效块 ID 反查回真实坐标，并对引用原文做比对校验，自动标记潜在幻觉。

```mermaid
flowchart LR
    A["PDF 文档"] --> B["PyMuPDF 行级解析"]
    B --> C["文本块 (B1..Bn) + 归一化 bbox"]
    C --> D["LLM 结构化提取 (JSON)"]
    D --> E["字段值 + source_block_ids + 置信度"]
    E --> F["后端坐标反查与原文校验"]
    F --> G["pdf.js 渲染 + SVG 高亮校对"]
```

## 方案对比

| 工具 | 开源 | 本地优先 | 可视化校对 UI | 计费模式 |
| :--- | :--- | :--- | :--- | :--- |
| **CiteGrid (v0.2)** | 是（MIT） | 是（PyMuPDF + 本地/自备 LLM） | 是（左图右表联动校对 + 原地微调） | 免费（自备 LLM 或本地 Ollama） |
| **云端商业方案**（如 Reducto Studio、LlamaExtract） | 否（闭源平台） | 云端为主（自托管仅限企业版） | 是（带溯源引用的 Web 工作台） | 按量/积分制（含免费额度与付费/企业版） |
| **开源解析库**（如 Docling、MinerU、PyMuPDF） | 是 | 是 | 提供解析体验页（`docling-serve`、`mineru-gradio`）；无表格校对工作台 | 免费（开源） |

CiteGrid 构建在确定性解析器之上（v0.2 使用 PyMuPDF，v0.3 计划接入 Docling），专注于交互式提取与人工溯源校对体验。

## 本地开发与打包

```bash
# 1. 运行后端单元测试
uv run pytest

# 2. 构建前端并同步静态资源到 backend/citegrid/static/
python scripts/sync_frontend.py

# 3. 构建 Wheel 并在本地通过 uvx 验证启动
uv build --wheel
uvx --from . citegrid
```

前端开发热更新：同时启动后端（`uv run citegrid --no-browser`）与 Vite 开发服务器（`cd frontend && npm run dev`，`/api` 会自动代理至 `http://127.0.0.1:8765`）。

本地构建 GitHub Pages 离线 Demo：

```bash
cd frontend && VITE_DEMO_MODE=true npx vite build --base=/CiteGrid/
```

## 迭代路线图

- **v0.2（已发布）**：样本 PDF + 自然语言需求二合一 AI 自动建表；独立自定义模板管理与 `.citegrid-schema.json` 导入导出；跨文档批量增量补提、字段 Stale 变更感知与人工校对保护；校对台原地微调说明（`✎ 调说明`）并立即重抽。
- **v0.3（计划中）**：左侧 PDF 鼠标反向框选回填单元格；嵌套明细表（如发票多行商品明细）；接入 Docling 引擎支持扫描件 OCR 与复杂表格；命令行批处理（`citegrid extract ./pdfs -o out.xlsx`）。
- **v1.0（计划中）**：本地 SQLite 工作区持久化与断点续传；社区 Schema 模板库；MCP Server 模式供 Claude Code / Cursor 调用。

## Star History

<a href="https://www.star-history.com/#djjdingjiao-droid/CiteGrid&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=djjdingjiao-droid/CiteGrid&type=Date" />
  </picture>
</a>

## 贡献与协议

欢迎前往 [GitHub 仓库](https://github.com/djjdingjiao-droid/CiteGrid) 提交 Issue 或 Pull Request。

基于 [MIT License](./LICENSE) 开源。
