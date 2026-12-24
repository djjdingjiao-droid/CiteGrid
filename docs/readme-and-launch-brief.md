# 任务简报：撰写 CiteGrid 英文 README 首屏 + 发布文案

> 本文档交给另一个 AI 执行。请先阅读 `docs/citegrid-prd-and-plan.md`（项目定位、功能、路线图），再按下面要求产出。

## 0. 背景（一句话）
CiteGrid：开源、本地优先的 PDF 结构化提取工具，提供「左图右表」视觉溯源校对台（点表格单元格 → PDF 自动翻页并高亮原文坐标框）。`uvx citegrid` 一行启动，数据不出本机。目标：GitHub 获取 Star。

## 1. 硬性约束（不要违反）
- **只写 v0.1 真实存在的功能**，不得夸大。v0.1 不支持：OCR/扫描件、Docling、PDF 反向框选、数据库、嵌套明细表（这些写进 Roadmap 并标注 planned）。
- 引擎是 PyMuPDF；LLM 为任意 OpenAI 兼容接口（Ollama / DeepSeek / OpenAI 等）；API Key 仅存浏览器 localStorage。
- 不要点名贬低竞品；对比表只陈述事实（开源 / 本地 / 是否带校对 UI / 价格模式）。拿不准的竞品信息写 `TODO: verify`，不要编造。
- 未确定的链接、GIF、PyPI 状态一律用占位符：`<DEMO_GIF>`、`<LIVE_DEMO_URL>`、`<REPO_URL>`，不要虚构。
- 语气：简洁、工程师口吻，无营销空话和 emoji 堆砌（最多徽章区使用图标）。

## 2. 交付物（写入以下文件，不要改其他文件）

### A. `README.md`（英文，仅首屏 + 关键章节，约 120 行内）
按顺序包含：
1. 标题 + 一句话 tagline（沿用 PRD 英文定位，可优化措辞）
2. 徽章占位（License MIT、PyPI、Python ≥3.10、Stars）
3. `<DEMO_GIF>` 占位 + 一行说明 GIF 应展示什么（15 秒：点单元格 → PDF 跳转高亮 → 改低置信度字段 → 导出 Excel）
4. 快捷链接：Live Demo / 中文文档 `README_CN.md`
5. **Why CiteGrid**（3–4 个要点：local-first、visual verification、any OpenAI-compatible LLM、one-line start）
6. **Quick start**：`uvx citegrid`，以及 `--host/--port/--no-browser` 说明；Ollama 示例配置
7. **How citations work**：用 3–4 句 + PRD 里的 mermaid 流程简述“block_id 反查坐标，不让 LLM 猜坐标”
8. **Comparison** 表（CiteGrid vs 云端商业方案 vs Docling/MinerU 等解析库），仅事实
9. **Roadmap**（v0.2 / v1.0，取自 PRD）
10. Contributing / License

### B. `docs/launch-copy.md`（发布文案，英文为主，附中文版 V2EX/小红书/知乎）
每个渠道给 **2 个标题备选 + 正文**：
- **Show HN**：标题格式 `Show HN: CiteGrid – ...`，正文 ≤ 250 词，第一人称，说明动机、技术要点（block_id 溯源）、局限（v0.1 无 OCR）、征求反馈的具体问题。
- **Reddit**：r/LocalLLaMA、r/selfhosted 各一版（侧重点不同：本地模型 vs 自托管/隐私），遵守各版“自荐”礼仪，注明是开源免费。
- **V2EX / 知乎 / 小红书**：中文版，突出“发票/简历/论文批量抽取 + 数据不出本地”的使用场景；小红书版给出配图建议清单。
- **awesome-list PR 说明**：给 `awesome-selfhosted`、`awesome-rag` 各一段 PR 描述 + 一行条目（遵循各列表既有格式，先让执行者说明需核对格式）。
- **发布节奏清单**：建议发布日与时间（如周二至周四、美东上午）、发帖前检查项（撞名复核、Release、GIF、Live Demo 可访问）、发帖后 24 小时内回复评论的话术要点。

### C. `docs/readme-open-questions.md`
列出你在写作中遇到的、需要作者确认的事项（竞品事实核对、占位符、功能是否已实现等）。

## 3. 验收标准
- 所有功能陈述都能在 PRD 的 v0.1 范围内找到依据。
- 没有虚构的链接、数据、Star 数、基准测试结果。
- 首屏在不滚动的情况下，读者能看懂：它是什么、为什么不同、怎么一行启动。
- Show HN 正文不含营销用语（如 “revolutionary”、“game-changer”）。
- 占位符清单在 `readme-open-questions.md` 汇总。

## 4. 可直接发给执行 AI 的指令

> 请阅读 `docs/citegrid-prd-and-plan.md` 与 `docs/readme-and-launch-brief.md`，严格按简报完成 `README.md`、`docs/launch-copy.md`、`docs/readme-open-questions.md` 三个文件。只写 v0.1 真实功能，未知信息用占位符并记入 open-questions，不要虚构数据或链接。
