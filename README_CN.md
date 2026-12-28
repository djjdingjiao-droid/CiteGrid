# CiteGrid

在本机把 PDF、扫描件和截图整理为 Excel、CSV 或 JSON。点击结果回查原文，或直接框选原图建立字段和表格。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![PyPI](https://img.shields.io/pypi/v/citegrid.svg)](https://pypi.org/project/citegrid/)
[![Python >=3.10](https://img.shields.io/badge/Python-%3E%3D3.10-3776AB.svg)](https://github.com/djjdingjiao-droid/CiteGrid)
[![GitHub Stars](https://img.shields.io/github/stars/djjdingjiao-droid/CiteGrid?style=social)](https://github.com/djjdingjiao-droid/CiteGrid)

[在线演示](https://djjdingjiao-droid.github.io/CiteGrid/) · [English](./README.md) · [本地验收记录](./docs/v03-validation.md)

**v0.3.0** 新增扫描件与图片的本机 OCR、原图框选、多行表格和规则批量复用。

安装 [uv](https://docs.astral.sh/uv/) 后即可启动打包的工作台；只有从源码构建才需要 Node.js：

```bash
uvx --from citegrid==0.3.0 citegrid
```

![CiteGrid 电子发票校对工作台](./docs/demo-preview.png)

*图中是 v0.2 的电子发票示例。v0.3 保留了点击字段定位原文的操作，也可以从原文反向框选。*

## 本地预览

在已经构建的工作区中，可以直接打开 `frontend/dist-demo/CiteGrid-offline.html`，无需启动服务器。这个文件内含六份 PDF 和一张订单截图，只使用预置结果。用 `cd frontend && npm run build:offline` 可重新生成。处理自己的文档时使用下方的本地工作台。

![五行订单练习图](./frontend/public/demo/orders.png)

本机 Apple 芯片 Mac 上，新环境安装含依赖约 390 MiB，首次运行后约 404 MiB。首次冷启动和首次识字可能各需十几秒。首次安装和重新创建临时环境需要准备依赖包，断网运行请保留已安装的环境。

## 从源码启动

需要 Python 3.10 或更高版本、[uv](https://docs.astral.sh/uv/) 和 Node.js 22.13 或更高版本。首次安装需要下载依赖。OCR 模型随 Python 依赖安装，正常推理无需联网。

```bash
uv sync --frozen
(cd frontend && npm ci && npm run build)
uv run --frozen python scripts/sync_frontend.py --skip-build
uv run --frozen citegrid
```

工作台默认使用 `http://127.0.0.1:8765`，端口被占用时自动顺延。可用 `--port 8766` 指定起始端口，用 `--no-browser` 禁止自动打开网页。本地服务没有登录验证，请保留回环地址。

## 从一张截图开始

1. 选择「导入文档」，把文件拖入工作台，或在输入框外按 ⌘V / Ctrl+V 粘贴截图。每个文件默认独立。多张图片可勾选、排序后合并，原件仍可单独校对。
2. 保持「自动识别」。电子 PDF 优先用原生文字，扫描页和缺少文字层的图片区域使用本机 OCR。空白、读取失败和部分可用有不同提示。需要时可以只重读选区并先检查候选。
3. 点击「框选」，在原图上框出编号或金额，校对预览后填入现有字段或新建字段。对于列表，连同表头框住数据，选择「提取为表格」，检查列线、表头、起始列与结束条件。预览默认只显示前 3 行，总行数另列。确认后使用整份结果。
4. 点击单元格查看原文位置。重复金额按行分别定位。结构冲突需要调整列线、重读或手动更正。可撤销最近一次变更。常用规则可以另存，并用 `.citegrid-schema.json` 交换。
5. 选择「应用到其他文档」，复核勾选范围。先在一份目标上试提，确认后复用试提结果。失败项可单独重试。手改、重选出处和已确认的值默认受保护。强制重提时先检查覆盖范围。

可用 `frontend/public/demo/orders.png` 练习。正确结果为 5 行、金额合计 926.00，第三行数量为空，第四行数量为 20、金额为 399.00。框选与固定区域提取无需模型或密钥。

| 选择的数据结构 | 适用场景 | 交付方式 |
| --- | --- | --- |
| 一份一行 | 发票、论文、简历 | 保留旧单行格式，支持 String、Number、Date、List |
| 每条一行 | 订单截图、流水清单 | 每条记录有独立行标识，保留文件名和文档 ID |
| 基本信息和明细 | 订单及商品 | Excel 两个工作表按文档 ID 关联，JSON 保留明细数组 |

导出前可限定当前模板中勾选的文档、仅已核对的文档及是否包含出处。CSV 为 UTF-8 BOM，打开时把编号列指定为文本，保留 `0007`。基本信息在明细 CSV 中会重复，主表总额每个文档只计算一次。确认部分导出时，未决单元格留空，行身份未定的整行排除。先核对预览中的遗漏范围。

## 数据与隐私

- 支持 PDF、PNG、JPEG、BMP、TIFF 和静态 WebP。多页 TIFF 视为一个文件。默认单文件 50 MiB，最多 300 页，每幅图最多 4,000 万像素，单边不超过 50,000 像素。可用 `CITEGRID_MAX_UPLOAD_MB` 调整单文件限制。实际限制见 `/api/v2/capabilities`。
- **固定区域**使用本机已有文字和已确认的位置。**智能提取**与模型建表会把任务所需的文字、位置及字段要求发送到所选模型。可使用 Ollama 的 `http://localhost:11434/v1` 与已安装模型，或自行配置 OpenAI 兼容服务。远端调用可能计费，取消后已发出的请求也可能计费。
- **外部 OCR** 使用单独凭据。通用 HTTP 和百度含位置接口在确认后发送指定 PNG 裁片。连接测试使用程序生成的图片。外部识别配置放在当前页面内存。模型档案及其密钥沿用浏览器本地存储，请只在受信任的个人环境中使用。详见[接入指南](./docs/ocr-http-v1.md)和[本地 OCR 依赖](./docs/ocr-dependencies.md)。
- **保存与恢复**依赖同一浏览器、站点与端口。模板和偏好保存在本机浏览器，校对结果、作业回执及撤销记录使用 IndexedDB。原件由运行中的本地进程临时管理。服务重启后原件失效，浏览器中留存的结果可通过恢复入口导出。看到未保存或其他标签页冲突时，先下载副本，避免刷新丢失修改。响应中断时先查回执，谨慎决定是否重试。
- **回退前**保留原件，导出模板和校对结果，停止新服务。可在另一目录启动 v0.2.0 并使用独立端口。旧版本只能处理兼容的单条记录与文字 PDF，无法读取新版多行快照。请勿清理浏览器数据。重新使用相同站点的新版工作台可访问保留下来的校对副本。

## 开发与本地打包

后端用 `uv run --frozen citegrid --no-browser` 启动。另开终端运行 `cd frontend && npm run dev`。Vite 默认在 5173 端口，API 代理指向 8765。使用其他端口时可设 `CITEGRID_DEV_API=http://127.0.0.1:8766`。

```bash
uv run --frozen pytest
(cd frontend && npm test && npm run typecheck && npm run build)
uv run --frozen python scripts/sync_frontend.py --skip-build
uv build --out-dir dist/v0.3.0
uvx --from ./dist/v0.3.0/citegrid-0.3.0-py3-none-any.whl citegrid --no-browser
```

静态演示使用预置截图、坐标和 PDF。可在浏览器内练习框选、校对和导出 CSV/JSON。处理自己的文件或导出 Excel 需要本地工作台。演示产物单独构建，不同步进 Python 包。

```bash
(cd frontend && VITE_DEMO_MODE=true npm run build -- --base=/CiteGrid/ --outDir=dist-demo/CiteGrid)
uv run --frozen python tests/serve_demo.py frontend/dist-demo/CiteGrid
```

访问 `http://127.0.0.1:5175/CiteGrid/`。验证步骤、样本限制与尚未完成的真实服务联调见[验收记录](./docs/v03-validation.md)。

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
