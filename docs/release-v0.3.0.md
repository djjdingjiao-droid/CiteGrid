# CiteGrid v0.3.0

把 PDF、扫描件和截图整理为可回查原文的 Excel、CSV 或 JSON。

## 新增功能

- 本机 OCR：支持扫描 PDF、图片和长图，可对整页或选区重新识别。
- 原图框选：从原文直接创建字段或表格，支持列线调整和出处定位。
- 多行结果：支持一份一行、每条一行、基本信息与明细三种结构。
- 规则复用：先在目标文档试提，再批量应用；失败项可单独重试。
- 校对与恢复：保留手工修改，支持撤销、刷新恢复和写入冲突提示。
- 智能提取：可配置 DeepSeek 等 OpenAI 兼容模型，用文字、位置和字段要求生成结构化结果。

## 安装与启动

需要 Python 3.10 或更高版本和 [uv](https://docs.astral.sh/uv/)。

```bash
uvx --from citegrid==0.3.0 citegrid
```

已用 `uv tool install` 安装的用户：

```bash
uv tool upgrade citegrid
```

## 使用提示

- 首次安装需要下载依赖，识字模型随依赖安装；本机识字和固定区域提取可离线使用。
- 原件只在本地服务运行期间保留。升级或重启前，请保留原始文件并导出重要校对结果和模板。
- 旧版只能读取兼容的单行数据，不能读取新版多行结果。

[在线演示](https://djjdingjiao-droid.github.io/CiteGrid/) · [中文说明](https://github.com/djjdingjiao-droid/CiteGrid/blob/main/README_CN.md)
