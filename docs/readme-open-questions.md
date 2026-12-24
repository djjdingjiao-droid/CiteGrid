# README 与发布文案待确认清单（Open Questions）

本文档汇总撰写 `README.md` 与 `docs/launch-copy.md` 过程中尚未确定、需作者在正式发布前逐项核对或替换的事项。

---

## 1. 占位符汇总（发布前必须全部替换）

| 占位符 | 出现位置 | 用途说明 |
| :--- | :--- | :--- |
| `<DEMO_GIF>` | `README.md`、`docs/launch-copy.md` | 15 秒实机录屏 GIF 链接（展示：点单元格 → PDF 跳转高亮 → 修改低置信度字段 → 导出 Excel） |
| `<LIVE_DEMO_URL>` | `README.md`、`docs/launch-copy.md` | GitHub Pages 免安装离线静态 Demo 访问地址（内置 3 份脱敏示例） |
| `<REPO_URL>` | `README.md`、`docs/launch-copy.md` | GitHub 仓库完整 URL（例如 `https://github.com/<owner>/citegrid`） |
| `<PYPI_URL>` | `README.md` | PyPI 项目页地址（例如 `https://pypi.org/project/citegrid/`） |
| `<BADGE_LICENSE_URL>` | `README.md` | MIT License 徽章图片 URL（如 shields.io） |
| `<BADGE_PYPI_URL>` | `README.md` | PyPI 版本徽章图片 URL |
| `<BADGE_PYTHON_URL>` | `README.md` | Python `>=3.10` 徽章图片 URL |
| `<BADGE_STARS_URL>` | `README.md` | GitHub Stars 徽章图片 URL |

---

## 2. 竞品与外部生态事实核对（`TODO: verify` 清单）

为避免虚构或过时信息，对比表及 PR 模板中对以下外部事实标注了 `TODO: verify`，请作者在发布前逐项查证：

1. **云端商业方案（Reducto Studio / LlamaExtract）**：
   - 开源状态：两者目前是否仍为闭源（或是否存在部分开源 SDK / 组件）？
   - 部署模式：是否提供企业自托管（Self-hosted / VPC / On-prem）版本，而不仅仅是云端托管？
   - 视觉校对 UI：两个产品当前是否都内置了可视化坐标高亮与人工校对工作台？
   - 定价模式：当前实际计费方式（按页/按积分/订阅制/免费额度）是否与“Usage / subscription”一致？
2. **开源解析库（Docling / MinerU / PyMuPDF）**：
   - Docling 与 MinerU 当前是否已经推出了官方 Web UI 或官方可视化校对工具（例如 Playground / Serve UI）？若已有，需调整“Library/CLI-first”表述以保持客观准确。
3. **awesome-list 目标仓库与收录规范**：
   - `awesome-selfhosted`：请核对 `CONTRIBUTING.md` 的精确条目格式、分类归属、以及项目成熟度/自托管要求（该列表通常对早期 v0.1 项目或偏桌面单机工具审核较严，需确认是否达标）。
   - `awesome-rag`：GitHub 上存在多个同名或相近的 RAG 清单，请确认具体要提 PR 的目标仓库 URL、目标分类及条目写法。

---

## 3. 代码、文件与 v0.1 功能落地状态确认

经检查当前仓库工作区，目前仅存在 `docs/` 下的设计文档与原型，**正式代码、打包配置与部分链接目标尚未创建**。在正式发布 `README.md` 与推广文案前，需逐项确认以下内容已真实落地并通过验收：

1. **仓库基础文件**：
   - 根目录 `LICENSE`（MIT）尚未创建，但 `README.md` 已链接 `./LICENSE`。
   - 根目录 `README_CN.md` 尚未创建，但 `README.md` 已链接 `./README_CN.md`。
2. **包名与仓库名撞名复核**：
   - 需按 PRD Phase 4B 要求人工再次确认 GitHub 仓库名 `CiteGrid` 与 PyPI 包名 `citegrid` 均无冲突；若发生更名，需同步修改 `README.md`、CLI 命令及所有发布文案。
3. **打包与 CLI 实测**：
   - `uvx citegrid` 是否已公网发布至 PyPI，且在无 Node.js / 无 Docker 的干净环境中一行启动无静态资源 404？
   - CLI 参数 `--host`（默认 `127.0.0.1`，显式 `0.0.0.0` 时打印无鉴权警告）、`--port`（默认 `8765`，冲突自动顺延）、`--no-browser` 是否全部按 PRD 实现？
4. **核心功能与边界核对**：
   - 3 套内置模板（`invoice` / `paper` / `resume`）及 4 种字段类型（`String` / `Number` / `Date` / `List`）是否全部可用？
   - 低置信度预警阈值 `< 0.80`、原文归一化比对校验、幻觉 `block_id` 静默丢弃并标黄预警、`response_format` 不支持时的自动降级是否均已实现？
   - 无文字层 PDF 的 `NO_TEXT_LAYER` 提示与长文档超过 `60000` 字符（`CITEGRID_MAX_PROMPT_CHARS`）按页截断并提示 `DOC_TRUNCATED` 是否与最终代码一致？
   - Ollama 示例配置（`http://localhost:11434/v1` + `qwen2.5:14b`）是否经过实机跑通？若实测换用其他推荐模型（如体积更小、本地机器更易跑通的模型），建议同步更新 README 与 Reddit 文案。
   - `.xlsx`（冻结首行、低置信度浅黄标色、可选出处/置信度列）、`.csv`（UTF-8 BOM 中文无乱码）、`.json`（完整 `citations` 坐标数组）是否均已验证通过？
   - API Key 是否确实仅存浏览器 `localStorage` 且不写入后端磁盘？
   - GitHub Pages 离线 Demo 的 3 份脱敏示例是否已通过 `scripts/build_demo_data.py` 生成，且浏览器端高亮坐标精确对齐？

---

## 4. 策略与文案细节待确认

1. **Tagline 是否提及竞品名**：PRD 原英文定位包含 `alternative to Reducto Studio & LlamaExtract`，本次 `README.md` 首屏采用了不点名竞品的中立写法，仅在 Comparison 表中以事实方式列举。请确认是否保留当前克制风格，或需要在首屏直接点名以承接搜索流量。
2. **安装命令是否补充 `pip` / `pipx`**：目前 `README.md` 仅给出 `uvx citegrid`（贴合 PRD 主推路径）。请确认 v0.1 是否需要补充 `pip install citegrid && citegrid` 作为未安装 `uv` 用户的备选命令。
3. **中英文文档同步节奏**：如果在发 V2EX / 知乎 / 小红书时 `README_CN.md` 尚未完工，需暂时隐藏 `README.md` 中的中文文档链接，避免首批访客点到 404。
4. **小红书配图脱敏确认**：录制 GIF 与截取小红书 6 张配图时，请确认所有发票号码、公司名、简历姓名与联系方式均为脚本生成的脱敏虚构样本，避免泄露真实个人信息。
