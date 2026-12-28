// 零外部依赖 i18n：{zh,en} 字典 + 极简 useI18n() Hook（useSyncExternalStore）。
import { useSyncExternalStore } from "react";
import type { Lang, Warning } from "./types";

export const LANG_STORAGE_KEY = "citegrid_lang";
export const GITHUB_URL = "https://github.com/djjdingjiao-droid/CiteGrid";

/** Regular English count nouns used in compact summaries. */
export function enCount(n: number, noun: string) {
  return n+" "+noun+(n===1?"":"s");
}

type Entry = { zh: string; en: string };

const dict = {
  "top.template.label": { zh: "提取模板", en: "Template" },
  "pdf.title": { zh: "原文预览", en: "PDF preview" },
  "pdf.dropHint": { zh: "支持批量导入，请使用可选中文字的 PDF", en: "Choose one or more PDFs with selectable text." },
  "pdf.choose": { zh: "选择 PDF 文件", en: "Choose PDF files" },
  "data.preview": { zh: "{name} · {n} 个字段", en: "{name} · {n} fields" },
  "data.preview.edit": { zh: "编辑字段", en: "Edit fields" },
  "data.preview.hint": { zh: "提取后，点击字段即可查看原文出处。", en: "After extraction, select a field to see its source." },

  // 顶栏
  "app.name": { zh: "CiteGrid", en: "CiteGrid" },
  "app.version": { zh: "v0.2", en: "v0.2" },
  "top.demoBadge": { zh: "离线演示", en: "Demo" },
  "top.demoBadge.title": { zh: "当前为浏览器离线演示，点击查看本地运行命令", en: "Offline browser demo — click to run locally" },
  "top.model.title": { zh: "配置本地 Ollama 或 OpenAI 兼容模型", en: "Configure local Ollama or OpenAI-compatible model" },
  "top.model.unconfigured": { zh: "配置模型", en: "Setup model" },
  "top.schema": { zh: "字段设置", en: "Schema" },
  "top.schema.title": { zh: "增删改当前模板提取字段", en: "Edit extraction schema fields" },
  "top.schemaPill": { zh: "{name} · {n} 字段", en: "{name} · {n} fields" },
  "top.schemaPill.title": { zh: "点击管理模板与自定义提取字段（增删改、拖动排序）", en: "Manage templates & customize extraction fields" },
  "top.export": { zh: "导出数据", en: "Export" },
  "top.export.title": { zh: "导出结构化数据（Excel / CSV / JSON）", en: "Export structured data (Excel / CSV / JSON)" },
  "top.local": { zh: "uvx 本地运行", en: "Run locally" },
  "top.local.title": { zh: "查看 uvx citegrid 一键本地启动命令", en: "View one-command uvx citegrid local launch guide" },
  "top.star": { zh: "Star", en: "Star" },
  "top.star.title": { zh: "在 GitHub 上给 CiteGrid 点 Star", en: "Star CiteGrid on GitHub" },
  "top.lang.title": { zh: "切换语言 / Switch language", en: "Switch language / 切换语言" },
  "top.theme.title": { zh: "切换浅色/深色主题", en: "Toggle light/dark theme" },
  "top.theme.aria": { zh: "切换浅色或深色主题", en: "Toggle light or dark theme" },
  "top.template.aria": { zh: "选择业务模板", en: "Select schema template" },
  "top.template.loading": { zh: "加载模板中…", en: "Loading templates…" },
  "top.template.error": { zh: "模板加载失败", en: "Failed to load templates" },
  "top.template.retry": { zh: "重试模板", en: "Retry" },
  "tpl.group.builtin": { zh: "内置模板", en: "Built-in Templates" },
  "tpl.group.custom": { zh: "自定义模板", en: "Custom Templates" },
  "tpl.group.builtinShort": { zh: "内置", en: "Built-in" },
  "tpl.group.customShort": { zh: "自定义", en: "Custom" },

  // 弹窗通用
  "modal.close": { zh: "关闭", en: "Close" },
  "modal.cancel": { zh: "取消", en: "Cancel" },

  // Schema 编辑器弹窗
  "schema.title": { zh: "模板与字段", en: "Templates and fields" },
  "schema.tabsAria": { zh: "选择要编辑的模板", en: "Select template to edit" },
  "schema.customizedBadge": { zh: "已自定义", en: "Custom" },
  "schema.unsavedHint": { zh: "有未保存修改", en: "Unsaved changes" },
  "schema.desc": {
    zh: "拖动字段可调整顺序。应用后，校对、汇总、提取和导出都将使用这些字段。",
    en: "Drag to reorder fields. Applying updates review, summary, extraction and export.",
  },
  "schema.typesHint": { zh: "支持 String / Number / Date / List", en: "Supports String / Number / Date / List" },
  "schema.reset": { zh: "↺ 恢复默认", en: "↺ Reset default" },
  "schema.apply": { zh: "应用 Schema", en: "Apply Schema" },
  "schema.add": { zh: "＋ 新增字段", en: "+ Add field" },
  "schema.remove": { zh: "删除字段", en: "Remove field" },
  "schema.dragTitle": { zh: "上下拖动调整顺序（支持键盘 ↑/↓）", en: "Drag up/down to reorder (or press ↑/↓)" },
  "schema.dragAria": { zh: "拖动调整「{label}」顺序（或按 ↑/↓ 键）", en: "Drag to reorder “{label}” (or press ↑/↓)" },
  "schema.dragFallbackLabel": { zh: "未命名字段", en: "Untitled field" },
  "schema.labelPlaceholder": { zh: "字段名称（如：公司名称）", en: "Field label (e.g. Company)" },
  "schema.labelAria": { zh: "字段名称", en: "Field label" },
  "schema.typeAria": { zh: "字段类型", en: "Field type" },
  "schema.descPlaceholder": { zh: "提取说明（可选，如：办公地点表中的公司名）", en: "Extraction instruction (optional)" },
  "schema.descAria": { zh: "提取说明", en: "Extraction instruction" },
  "schema.minOne": { zh: "Schema 至少保留 1 个字段", en: "Schema must keep at least 1 field" },
  "schema.updated": { zh: "✓ Schema 已更新（共 {n} 个字段）", en: "✓ Schema updated ({n} fields)" },
  "schema.resetDone": { zh: "↺ 已恢复当前模板默认 Schema", en: "↺ Reset schema to template default" },
  "schema.tpl.new": { zh: "＋ 新建模板", en: "+ New template" },
  "schema.tpl.newTitle": { zh: "从样本或要求新建模板", en: "Create a template from a sample or instructions" },
  "schema.tpl.import": { zh: "导入 JSON", en: "Import JSON" },
  "schema.tpl.importTitle": { zh: "从 .citegrid-schema.json 导入单套模板", en: "Import a template from .citegrid-schema.json" },
  "schema.tpl.defaultName": { zh: "自定义模板 {n}", en: "Custom Template {n}" },
  "schema.tpl.customBadge": { zh: "自定义模板", en: "Custom template" },
  "schema.tpl.rename": { zh: "重命名", en: "Rename" },
  "schema.tpl.renamePlaceholder": { zh: "输入模板名称…", en: "Enter template name…" },
  "schema.tpl.renameSave": { zh: "保存", en: "Save" },
  "schema.tpl.renameEmpty": { zh: "模板名称不能为空", en: "Template name cannot be empty" },
  "schema.tpl.renamedToast": { zh: "✓ 已将模板重命名为「{name}」", en: "✓ Renamed template to “{name}”" },
  "schema.tpl.export": { zh: "导出 JSON", en: "Export JSON" },
  "schema.tpl.exportedToast": { zh: "已导出模板：{filename}", en: "Exported template: {filename}" },
  "schema.tpl.importedToast": { zh: "✓ 已导入模板「{name}」（{n} 个字段）", en: "✓ Imported template “{name}” ({n} fields)" },
  "schema.tpl.importErr.INVALID_JSON": { zh: "导入失败：文件不是有效的 JSON 格式", en: "Import failed: file is not valid JSON" },
  "schema.tpl.importErr.INVALID_FORMAT": { zh: "导入失败：仅支持 citegrid-schema v1 模板文件", en: "Import failed: expected citegrid-schema v1 format" },
  "schema.tpl.importErr.EMPTY_NAME": { zh: "导入失败：模板缺少有效名称", en: "Import failed: template name is missing" },
  "schema.tpl.importErr.EMPTY_SCHEMA": { zh: "导入失败：模板未包含任何字段", en: "Import failed: template has no fields" },
  "schema.tpl.importErr.INVALID_FIELD": {
    zh: "导入失败：字段定义不合法（需包含有效 key、label 与 String/Number/Date/List 类型）",
    en: "Import failed: invalid field entry (requires key, label, and String/Number/Date/List type)",
  },
  "schema.tpl.delete": { zh: "删除模板", en: "Delete" },
  "schema.tpl.deleteConfirmTitle": { zh: "确认删除自定义模板", en: "Delete Custom Template" },
  "schema.tpl.deleteConfirmDesc": {
    zh: "确定要删除自定义模板「{name}」吗？删除后不可恢复（建议先导出 JSON 备份）。",
    en: "Delete custom template “{name}”? This cannot be undone (export JSON first if you want a backup).",
  },
  "schema.tpl.deleteConfirmWithDocs": {
    zh: "自定义模板「{name}」当前被会话中的 {n} 份文档引用。确认删除后，这些文档将自动回退至「{fallback}」（保留 PDF 解析结果，清空不匹配的提取字段）。确定继续吗？",
    en: "Custom template “{name}” is currently assigned to {n} document(s). Deleting it will safely reassign them to “{fallback}” (keeping parsed PDFs and clearing mismatched extracted fields). Continue?",
  },
  "schema.tpl.deleteConfirmBtn": { zh: "确认删除", en: "Delete template" },
  "schema.tpl.deletedToast": { zh: "已删除自定义模板「{name}」", en: "Deleted custom template “{name}”" },
  "schema.tpl.deletedWithDocsToast": {
    zh: "已删除「{name}」，{n} 份关联文档已安全回退至「{fallback}」",
    en: "Deleted “{name}”; {n} document(s) reassigned to “{fallback}”",
  },
  "schema.tpl.createdToast": { zh: "✓ 已创建自定义模板「{name}」（{n} 个字段）", en: "✓ Created custom template “{name}” ({n} fields)" },
  "schema.ai.title": { zh: "按样本或要求建表", en: "Draft from a sample or instructions" },
  "schema.ai.subtitle": { zh: "根据样本文档或提取要求生成草稿", en: "Review the proposed fields before saving" },
  "schema.ai.sampleDoc": { zh: "参考样本（可选）", en: "Sample document (optional)" },
  "schema.ai.noSampleDoc": { zh: "不使用样本", en: "No sample" },
  "schema.ai.docOption": { zh: "{name}（{n} 页）", en: "{name} ({n} pg)" },
  "schema.ai.maxFields": { zh: "目标字段上限", en: "Max fields" },
  "schema.ai.maxFieldsOption": { zh: "{n} 个", en: "{n}" },
  "schema.ai.promptLabel": { zh: "提取需求描述（可选）", en: "Extraction requirements (optional)" },
  "schema.ai.promptPlaceholder": {
    zh: "描述你想提取的字段，例如：从这批租房合同中提取甲方、乙方、房屋地址、月租金、押金、起止日期和违约金条款…",
    en: "Describe what to extract, e.g. Extract lessor, lessee, property address, monthly rent, security deposit, lease dates, and penalty clauses…",
  },
  "schema.ai.examplesLabel": { zh: "一键示例：", en: "Examples:" },
  "schema.ai.example.lease.tag": { zh: "租房合同", en: "Lease Agreement" },
  "schema.ai.example.lease.prompt": {
    zh: "从房屋租赁合同中提取出租方（甲方）、承租方（乙方）、房屋地址、月租金、押金金额、租期起止日期及违约责任条款",
    en: "Extract lessor (Party A), lessee (Party B), property address, monthly rent, security deposit, lease start/end dates, and breach penalty terms",
  },
  "schema.ai.example.po.tag": { zh: "采购订单", en: "Purchase Order" },
  "schema.ai.example.po.prompt": {
    zh: "从采购订单中提取订单编号、下单日期、供应商名称、采购方名称、商品明细摘要、不含税金额、含税总金额及交货日期",
    en: "Extract PO number, order date, supplier name, buyer name, line item summary, subtotal, total amount, and delivery date",
  },
  "schema.ai.example.medical.tag": { zh: "体检报告", en: "Checkup Report" },
  "schema.ai.example.medical.prompt": {
    zh: "从体检报告中提取受检人姓名、体检日期、体检机构、身高体重BMI、血压、异常指标汇总列表及主检医师建议",
    en: "Extract examinee name, checkup date, medical center, BMI, blood pressure, abnormal findings list, and physician advice",
  },
  "schema.ai.needInputHint": {
    zh: "请选择已识别的样本，或填写提取要求",
    en: "Select a readable document or enter extraction instructions",
  },
  "schema.ai.generateBtn": { zh: "生成字段", en: "Generate fields" },
  "schema.ai.generating": { zh: "正在生成草稿…", en: "Generating schema draft…" },
  "schema.ai.cancelBtn": { zh: "取消", en: "Cancel" },
  "schema.ai.demoBanner": {
    zh: "可试用预置草稿。在本地运行 uvx citegrid 可按需建表。",
    en: "Try a sample draft here. Run uvx citegrid locally to use your own instructions.",
  },
  "schema.ai.demoPresetLease": { zh: "一键体验：租房合同草稿", en: "Try preset: Lease Agreement" },
  "schema.ai.demoPresetPo": { zh: "一键体验：采购订单草稿", en: "Try preset: Purchase Order" },
  "schema.ai.draftTitle": { zh: "生成草稿预览", en: "Generated Draft Preview" },
  "schema.ai.draftMeta": { zh: "{model} · {ms} ms", en: "{model} · {ms} ms" },
  "schema.ai.suggestedName": { zh: "建议模板名", en: "Suggested name" },
  "schema.ai.selectAll": { zh: "全选 ({selected}/{total})", en: "Select all ({selected}/{total})" },
  "schema.ai.discard": { zh: "丢弃草稿", en: "Discard" },
  "schema.ai.samplePrefix": { zh: "示例：", en: "Sample: " },
  "schema.ai.minSelected": { zh: "请至少勾选 1 个字段名称非空的候选字段", en: "Check at least 1 candidate field with a non-empty label" },
  "schema.ai.saveAsNew": { zh: "存为新模板", en: "Save as new template" },
  "schema.ai.appendCurrent": { zh: "追加到当前模板", en: "Append to current" },
  "schema.ai.replaceCurrent": { zh: "替换当前模板字段", en: "Replace current fields" },
  "schema.ai.savedNewToast": { zh: "已存为新模板「{name}」（{n} 个字段）", en: "Saved new template “{name}” ({n} fields)" },
  "schema.ai.appendedToast": {
    zh: "＋ 已追加 {n} 个字段到当前草稿（点底部「应用 Schema」保存生效）",
    en: "+ Appended {n} fields to current draft (click Apply Schema to save)",
  },
  "schema.ai.replacedToast": {
    zh: "⇄ 已用 {n} 个字段替换当前草稿（点底部「应用 Schema」保存生效）",
    en: "⇄ Replaced current draft with {n} fields (click Apply Schema to save)",
  },

  // 模型配置弹窗
  "model.title": { zh: "模型设置", en: "Model settings" },
  "model.privacyTitle": { zh: "数据处理方式", en: "Data handling" },
  "model.privacyDesc": {
    zh: "默认在本机识别文字。智能提取和按要求建表会向所选模型发送相关文字、位置和提取说明。模型密钥保存在此浏览器中。",
    en: "Text recognition runs locally by default. Smart extraction and template drafting send relevant text, positions and instructions to the selected model. Model keys stay in this browser.",
  },
  "model.presets": { zh: "模型档案", en: "Provider profiles" },
  "model.provider.ollama": { zh: "Ollama", en: "Ollama" },
  "model.provider.deepseek": { zh: "DeepSeek", en: "DeepSeek" },
  "model.provider.openai": { zh: "OpenAI", en: "OpenAI" },
  "model.provider.gemini": { zh: "Gemini", en: "Gemini" },
  "model.provider.custom": { zh: "自定义", en: "Custom" },
  "model.tab.inUse": { zh: "使用中", en: "Active" },
  "model.tab.configured": { zh: "已配置", en: "Saved" },
  "model.tab.unconfigured": { zh: "未配置", en: "Not set" },
  "model.tab.configuredHint": { zh: "已配置，点击立即切换生效", en: "Saved — click to switch immediately" },
  "model.tab.unconfiguredHint": { zh: "尚未配置，填写必填项后保存启用", en: "Not configured yet — fill required fields to save" },
  "model.tab.switchedTip": { zh: "点已配好的标签会立即切换生效；修改后需点「保存并启用」更新。", en: "Clicking a saved tab switches immediately; click Save & use to update edits." },
  "model.tab.fillRequiredTip": { zh: "各标签独立保存、互不串 Key，填写必填项后点击「保存并启用」。", en: "Profiles are stored separately. Fill required fields, then click Save & use." },
  "model.baseUrl": { zh: "API Base URL", en: "API Base URL" },
  "model.name": { zh: "模型名称 (Model)", en: "Model name" },
  "model.apiKeyOptional": { zh: "API Key（本地 Ollama 可留空）", en: "API Key (optional for local Ollama)" },
  "model.apiKeyRequiredLabel": { zh: "API Key", en: "API Key" },
  "model.apiKeyOptionalPlaceholder": { zh: "本地 Ollama 可留空", en: "Optional for local Ollama" },
  "model.err.baseUrlRequired": { zh: "请填写 API Base URL", en: "API Base URL is required" },
  "model.err.baseUrlInvalid": { zh: "请输入以 http:// 或 https:// 开头的有效地址", en: "Enter a valid http:// or https:// URL" },
  "model.err.modelRequired": { zh: "请填写模型名称", en: "Model name is required" },
  "model.err.apiKeyRequired": { zh: "请填写 API Key", en: "API Key is required" },
  "model.testBtn": { zh: "测试连接", en: "Test connection" },
  "model.testBtnTitle": { zh: "通过本地后端发送最小 1 token 请求测试连通性", en: "Send a minimal 1-token probe via local backend" },
  "model.testing": { zh: "测试中…", en: "Testing…" },
  "model.testSuccess": { zh: "✓ 连接成功 · {ms} ms", en: "✓ Connected · {ms} ms" },
  "model.testFailed": { zh: "✕ {reason}", en: "✕ {reason}" },
  "model.testDemoHint": { zh: "离线 Demo 不发起真实请求", en: "Live tests disabled in demo mode" },
  "model.showKey": { zh: "显示", en: "Show" },
  "model.hideKey": { zh: "隐藏", en: "Hide" },
  "model.localStorageBadge": { zh: "仅存浏览器本地", en: "Browser localStorage only" },
  "model.demoBadge": { zh: "离线 Demo：不调用真实 API", en: "Demo mode: no live API calls" },
  "model.saveAndUse": { zh: "保存并启用", en: "Save & use" },
  "model.saved": { zh: "已保存并启用：{label}", en: "Saved & active: {label}" },
  "model.switched": { zh: "已切换至：{label}", en: "Switched to: {label}" },
  "model.unconfiguredToast": { zh: "请先配置并保存模型接口再开始提取", en: "Configure and save a model profile before extracting" },

  // 导出配置弹窗
  "export.title": { zh: "导出结构化数据", en: "Export Structured Data" },
  "export.xlsxDesc": { zh: "冻结表头与低置信度底色，Excel/WPS 直开", en: "Frozen header & amber highlights for Excel" },
  "export.xlsxDemoHint": { zh: "离线 Demo 仅支持 CSV/JSON，本地运行可用 .xlsx", en: "CSV/JSON in demo · .xlsx in local mode" },
  "export.csvDesc": { zh: "UTF-8 BOM 编码，中文打开无乱码", en: "UTF-8 BOM, Excel-friendly CJK encoding" },
  "export.jsonDesc": { zh: "保留完整 bbox 坐标供 RAG / 程序调用", en: "Full bbox citations for RAG & pipelines" },
  "export.includeCitations": {
    zh: "附带出处页码与置信度（便于审计溯源）",
    en: "Include source pages & confidence scores (audit trail)",
  },
  "export.verifiedOnly": {
    zh: "仅导出已人工核对完成的文档",
    en: "Export only human-verified documents",
  },
  "export.summary": {
    zh: "将导出 {docs} 份文档 × {fields} 个字段{cite} · {format} · {lang}表头",
    en: "Will export {docs} docs × {fields} fields{cite} · {format} · {lang} headers",
  },
  "export.summaryCite": { zh: "（含出处/置信度）", en: " (with citations)" },
  "export.footLocal": { zh: "通过无状态 POST /api/export 实时生成", en: "Generated via stateless POST /api/export" },
  "export.footDemo": { zh: "离线模式：100% 浏览器端生成文件", en: "Offline demo: generated in browser" },
  "export.confirm": { zh: "立即导出", en: "Export now" },
  "export.running": { zh: "正在生成…", en: "Exporting…" },
  "export.empty": { zh: "当前没有符合条件的文档可导出", en: "No matching documents to export" },
  "export.done": { zh: "已导出 {count} 份文档：{filename}", en: "Exported {count} docs: {filename}" },
  "export.demoBanner": { zh: "当前为离线 Demo 模式，支持浏览器端导出 .csv 与 .json；完整 .xlsx 导出请本地运行。", en: "Offline demo exports .csv and .json in-browser. Run locally for styled .xlsx." },
  "export.demoRunLocal": { zh: "查看 uvx 命令 →", en: "View uvx command →" },

  // 本地运行引导弹窗
  "local.title": { zh: "本地一键运行 CiteGrid", en: "Run CiteGrid Locally" },
  "local.desc": {
    zh: "安装 uv 后，在终端运行下方命令启动已发布版。试用 v0.3 的图片和框选功能，请按仓库说明从源码运行。",
    en: "Install uv and run this command for the published version. For v0.3 image import and selection, follow the source setup in the README.",
  },
  "local.copyBtn": { zh: "复制命令", en: "Copy" },
  "local.copiedBtn": { zh: "✓ 已复制", en: "✓ Copied" },
  "local.copied": { zh: "已复制：{cmd}", en: "Copied: {cmd}" },
  "local.bullet1": {
    zh: "v0.3 默认在本机识字，框选、固定区域提取与校对均可离线使用。",
    en: "In v0.3, text recognition runs locally by default. Selection, fixed regions and review work offline.",
  },
  "local.bullet2": {
    zh: "智能提取向所选模型发送相关文字、位置和指令。外部识字需另行确认发送的图片范围。",
    en: "Smart extraction sends relevant text, positions and instructions to your model. External OCR requires separate confirmation of the image area.",
  },
  "local.bullet3": {
    zh: "MIT 开源免费，前端产物内置于 Python Wheel，支持 .xlsx / .csv / .json 导出。",
    en: "MIT open source. Frontend bundled in the Python wheel with .xlsx / .csv / .json export.",
  },
  "local.gotIt": { zh: "知道了", en: "Got it" },

  // 离线 Demo 引导条
  "demo.sideBanner": { zh: "预置样例 · 修改仅本页有效", en: "Sample data · session only" },
  "demo.sideAction": { zh: "在本机使用自己的文档", en: "Use your documents locally" },
  "demo.toastUpload": { zh: "演示使用预置样例。请在本机运行 uvx citegrid 导入自己的文档。", en: "This demo uses sample data. Run uvx citegrid locally to work with your own documents." },
  "demo.toastExtract": { zh: "当前为离线 Demo 模式（已预置真实解析坐标），本地运行 uvx citegrid 可接入真实 LLM 提取", en: "Demo mode shows pre-extracted citations. Run uvx citegrid locally for live LLM extraction." },
  "demo.toastSchemaGen": {
    zh: "可在演示中试用预置草稿。运行 uvx citegrid 可在本机自定义建表。",
    en: "Try the preset drafts above in Demo mode, or run uvx citegrid locally for your own templates.",
  },

  // 侧栏
  "side.title": { zh: "文档队列", en: "Documents" },
  "side.count": { zh: "{n} 份", en: "{n}" },
  "side.collapse": { zh: "收起文档队列", en: "Collapse document queue" },
  "side.expand": { zh: "展开文档队列", en: "Expand document queue" },
  "side.aria": { zh: "文档队列", en: "Document queue" },
  "side.import": { zh: "导入 PDF", en: "Import PDFs" },
  "side.empty": { zh: "暂无文档", en: "No documents yet" },
  "side.filterAll": { zh: "全部模板", en: "All templates" },
  "side.filterAria": { zh: "按分类筛选文档", en: "Filter documents by category" },
  "side.filterEmpty": { zh: "「{name}」分类下暂无文档", en: "No documents in “{name}”" },
  "side.privacy": { zh: "原件在本地处理", en: "Originals are processed locally" },
  "side.delete": { zh: "删除文档", en: "Remove document" },
  "side.retry": { zh: "重试", en: "Retry" },
  "side.dismiss": { zh: "移除", en: "Dismiss" },
  "side.pages": { zh: "{n} 页", en: "{n} pg" },
  "side.templateAria": { zh: "切换「{name}」所属模板分类", en: "Change template for “{name}”" },
  "side.templateTitle": { zh: "切换此文档的提取模板分类", en: "Switch template category for this document" },
  "side.uploading": { zh: "上传解析中 {done} / {total}", en: "Parsing {done} / {total}" },
  "side.extractAll": { zh: "批量提取", en: "Extract all" },
  "side.extractProgress": { zh: "已完成 {done} / {total}", en: "Extracted {done} / {total}" },
  "side.incrementalProgress": { zh: "批量补提 {done} / {total}", en: "Syncing {done} / {total}" },
  "side.extractCancel": { zh: "取消", en: "Cancel" },
  "side.reviewProgress": { zh: "核对进度", en: "Review progress" },
  "side.verified": { zh: "✓ 已核对", en: "✓ Verified" },
  "side.needsReviewShort": { zh: "{n} 待复核", en: "{n} review" },
  "drop.hint": { zh: "松开鼠标，导入 PDF", en: "Drop to import PDFs" },

  // 文档状态
  "status.parsing": { zh: "解析中", en: "Parsing" },
  "status.parsed": { zh: "已解析", en: "Parsed" },
  "status.extracting": { zh: "提取中", en: "Extracting" },
  "status.extracted": { zh: "已提取", en: "Extracted" },
  "status.error": { zh: "失败", en: "Failed" },

  // PDF 区
  "pdf.aria": { zh: "原文与出处", en: "Document and sources" },
  "pdf.empty": { zh: "拖入 PDF 开始提取", en: "Drop PDFs here to start" },
  "pdf.loading": { zh: "正在加载 PDF…", en: "Loading PDF…" },
  "pdf.loadFailed": { zh: "PDF 渲染失败", en: "Failed to render PDF" },
  "pdf.parsingWait": { zh: "文档仍在解析中…", en: "Document is still being parsed…" },
  "pdf.prev": { zh: "上一页", en: "Previous page" },
  "pdf.next": { zh: "下一页", en: "Next page" },
  "pdf.focusOnly": { zh: "仅看选中", en: "Focus" },
  "pdf.focusOnly.title": { zh: "隐藏未选中字段的虚线框，减少视觉干扰", en: "Hide boxes of non-selected fields" },
  "pdf.blockMode": { zh: "文本块", en: "Blocks" },
  "pdf.blockMode.title": {
    zh: "查看本页文字块及其编号",
    en: "Show text blocks and their IDs",
  },
  "pdf.zoomOut": { zh: "缩小", en: "Zoom out" },
  "pdf.zoomIn": { zh: "放大", en: "Zoom in" },
  "pdf.fitWidth": { zh: "适应宽度", en: "Fit width" },
  "pdf.fitWidth.title": { zh: "适应当前视口宽度", en: "Fit to viewport width" },
  "engine.aria": { zh: "解析引擎", en: "Parsing engine" },
  "engine.pymupdf": { zh: "PyMuPDF", en: "PyMuPDF" },

  // 右侧校对台与汇总表
  "data.aria": { zh: "结构化数据校对区", en: "Structured data review" },
  "data.view.aria": { zh: "数据视图切换", en: "Data view switch" },
  "data.view.form": { zh: "字段校对", en: "Review" },
  "data.view.grid": { zh: "汇总表", en: "Summary" },
  "data.reextract": { zh: "重新提取", en: "Re-extract" },
  "data.reextract.title": { zh: "重新提取当前文档", en: "Re-extract this document" },
  "data.extractMissing": { zh: "补提 {n} 个新字段", en: "Extract {n} new" },
  "data.extractMissing.title": {
    zh: "只补提新增或未提取字段，保留其他字段与人工校对",
    en: "Extract only new fields without overwriting existing ones",
  },
  "data.extractUpdates": { zh: "补提 / 更新 {n} 个字段", en: "Sync {n} field(s)" },
  "data.extractUpdates.title": {
    zh: "仅补提新增及定义已变更（未人工修改）的字段，保留其他字段与校对状态",
    en: "Extract only new and changed (unedited) fields without touching others",
  },
  "data.startExtract": { zh: "提取当前文档", en: "Extract document" },
  "data.status.verified": { zh: "已核对", en: "Verified" },
  "data.status.needsReview": { zh: "{n} 项待复核", en: "{n} to review" },
  "data.status.ready": { zh: "待核对确认", en: "Ready to review" },
  "data.status.notExtracted": { zh: "尚未提取", en: "Not extracted" },
  "data.status.extracting": { zh: "提取中…", en: "Extracting…" },
  "data.status.parsing": { zh: "解析中…", en: "Parsing…" },
  "data.status.error": { zh: "失败", en: "Failed" },
  "data.filterReview": { zh: "仅待复核 ({n})", en: "To review ({n})" },
  "data.nextReview": { zh: "下一项", en: "Next to review" },
  "data.shortcutHint": { zh: "↑ ↓ 切换字段", en: "↑ ↓ Move between fields" },
  "data.banner.warn": {
    zh: "请对照原文检查标黄字段，核实后点击「确认无误」。",
    en: "Check highlighted values against the source and confirm each one.",
  },
  "data.banner.tip": {
    zh: "点击字段或高亮框，查看对应出处。",
    en: "Select a field or source highlight to locate its match.",
  },
  "data.empty.noDoc": { zh: "选择或导入文档开始校对", en: "Select or import a document to start reviewing" },
  "data.empty.parsing": { zh: "文档解析中，请稍候…", en: "Parsing document, please wait…" },
  "data.empty.extracting": { zh: "正在调用模型提取结构化字段…", en: "Extracting structured fields…" },
  "data.empty.parsed": {
    zh: "已解析 {pages} 页，共 {blocks} 个文本块",
    en: "Parsed {pages} pages and {blocks} text blocks",
  },
  "data.empty.noReview": {
    zh: "当前文档没有待复核项，可点击右下角「通过并下一份」继续审校。",
    en: "No fields need review here. Click Approve & Next below to continue.",
  },
  "data.empty.noSchema": { zh: "正在加载 Schema 模板…", en: "Loading schema template…" },
  "data.empty.errorTitle": { zh: "处理失败", en: "Processing failed" },
  "data.cite.none": { zh: "无原文出处", en: "No citation" },
  "data.cite.multi": { zh: "多块", en: "multi" },
  "data.cite.title": { zh: "归一化坐标：{coords}（点击定位）", en: "Normalized bbox: {coords} (click to locate)" },
  "data.cite.footerNone": { zh: "当前字段：无原文引用坐标", en: "Current field: no citation bbox" },
  "data.cite.footer": { zh: "溯源：{pages} · {blocks} · {coords}", en: "Source: {pages} · {blocks} · {coords}" },
  "data.field.notFound": { zh: "未找到", en: "Not found" },
  "data.field.notExtracted": { zh: "待提取", en: "Not extracted" },
  "data.field.stale": { zh: "定义已变更", en: "Schema changed" },
  "data.field.staleTitle": {
    zh: "字段类型或提取说明已修改，点击 ↻ 可按新定义重提",
    en: "Field type or instruction changed — click ↻ to re-extract",
  },
  "data.field.extracting": { zh: "提取中…", en: "Extracting…" },
  "data.field.reextract": { zh: "重新提取此字段", en: "Re-extract this field" },
  "data.field.extractOne": { zh: "提取此字段", en: "Extract this field" },
  "data.field.tune": { zh: "调说明", en: "Tune" },
  "data.field.tuneTitle": {
    zh: "原地微调此字段的提取说明与类型",
    en: "Tune this field's extraction instruction & type inline",
  },
  "data.field.tuneDescLabel": { zh: "提取说明 (Prompt)", en: "Extraction instruction" },
  "data.field.tuneDescPlaceholder": {
    zh: "补充抽取规则与格式说明，如：仅提取纯数字不含货币符号…",
    en: "Describe how to extract & format this field…",
  },
  "data.field.tuneTypeLabel": { zh: "字段类型", en: "Field type" },
  "data.field.tuneSaveBtn": { zh: "保存并重抽当前字段", en: "Save & re-extract" },
  "data.field.tuneHint": { zh: "⌘↵ 保存并重抽 · Esc 取消", en: "⌘↵ save & re-extract · Esc cancel" },
  "data.field.placeholderEmpty": { zh: "文档中未找到该字段，可手动补录…", en: "No value found. Enter manually…" },
  "data.field.placeholderNotExtracted": {
    zh: "新增字段尚未提取，可悬停点 ↻ 提取或手动补录…",
    en: "New field not extracted yet. Click ↻ or enter manually…",
  },
  "data.field.placeholder": { zh: "请输入字段值", en: "Enter field value" },
  "data.field.placeholderList": { zh: "多项用分号 ; 分隔", en: "Separate items with semicolons ;" },
  "data.field.edited": { zh: "已人工修正", en: "Edited" },
  "data.field.needsReviewPct": { zh: "{pct}% 需复核", en: "{pct}% review" },
  "data.field.confirm": { zh: "✓ 确认无误", en: "✓ Confirm" },
  "data.field.aiOrig": { zh: "原提取值 {val}", en: "Original value {val}" },
  "data.field.emptyVal": { zh: "(空)", en: "(empty)" },
  "data.field.restore": { zh: "还原提取值", en: "Restore original" },
  "data.verify.mark": { zh: "标记已核对", en: "Mark verified" },
  "data.verify.unmark": { zh: "取消核对", en: "Unverify" },
  "data.verify.next": { zh: "通过并下一份", en: "Approve & next" },
  "data.verify.nextTitle": { zh: "快捷键 Cmd/Ctrl + Enter", en: "Shortcut: Cmd/Ctrl + Enter" },

  // Schema 变更批量补提确认条 & 失败重试条
  "sync.banner.titleBoth": {
    zh: "Schema 已更新（新增 {added} 个字段，变更 {changed} 个字段），当前模板下有 {docs} 份已提取文档。",
    en: "Schema updated ({added} added, {changed} changed). {docs} extracted doc(s) in this template.",
  },
  "sync.banner.titleAdded": {
    zh: "Schema 已更新（新增 {added} 个字段），当前模板下有 {docs} 份已提取文档。",
    en: "Schema updated ({added} added). {docs} extracted doc(s) in this template.",
  },
  "sync.banner.titleChanged": {
    zh: "Schema 已更新（变更 {changed} 个字段），当前模板下有 {docs} 份已提取文档。",
    en: "Schema updated ({changed} changed). {docs} extracted doc(s) in this template.",
  },
  "sync.banner.titleInlineOne": {
    zh: "已更新「{label}」提取说明并重抽当前文档，同模板还有 {docs} 份已提取文档可同步重提。",
    en: "Updated “{label}” instruction and re-extracted current doc. Sync the remaining {docs} extracted doc(s)?",
  },
  "sync.banner.titleInlineMany": {
    zh: "已更新 {changed} 个字段的提取说明，同模板还有 {docs} 份已提取文档可同步重提。",
    en: "Updated {changed} field instructions. Sync the remaining {docs} extracted doc(s) in this template?",
  },
  "sync.banner.overwriteEdited": {
    zh: "同时覆盖手改、指定出处和已确认的值",
    en: "Also overwrite edited, relinked and confirmed values",
  },
  "sync.banner.batchBtn": { zh: "立即批量补提 ({n} 份)", en: "Batch sync ({n})" },
  "sync.banner.syncOthersBtn": { zh: "一键同步重提其余 {n} 份", en: "Sync remaining {n} doc(s)" },
  "sync.banner.currentBtn": { zh: "仅补提当前文档", en: "Current doc only" },
  "sync.banner.dismissBtn": { zh: "暂不补提", en: "Not now" },
  "sync.fail.title": {
    zh: "批量补提有 {fail} 份文档失败（成功 {ok} 份），原有字段均已保留：",
    en: "Batch sync failed on {fail} doc(s) ({ok} succeeded); existing fields preserved:",
  },
  "sync.fail.retryBtn": { zh: "↻ 一键重试失败文档 ({n} 份)", en: "↻ Retry failed ({n})" },
  "sync.fail.dismissBtn": { zh: "关闭", en: "Dismiss" },

  // 多文档汇总表
  "grid.hint": { zh: "单击单元格定位原图 · 双击单元格就地编辑", en: "Click to locate · double-click to edit inline" },
  "grid.expand": { zh: "展开汇总表", en: "Expand grid" },
  "grid.restore": { zh: "恢复布局", en: "Restore layout" },
  "grid.aria": { zh: "多文档结构化汇总表", en: "Multi-document summary grid" },
  "grid.caption": { zh: "{name}多文档提取汇总表", en: "{name} summary table" },
  "grid.colDoc": { zh: "文档（冻结列）", en: "Document" },
  "grid.colStatus": { zh: "状态", en: "Status" },
  "grid.cellNotFound": { zh: "— 未找到", en: "— Not found" },
  "grid.cellNotExtracted": { zh: "— 待提取", en: "— Pending" },
  "grid.cellTitle": { zh: "{val}（双击编辑）", en: "{val} (double-click to edit)" },
  "grid.cellStaleTitle": { zh: "{val}（定义已变更 · 双击编辑）", en: "{val} (Schema changed · double-click to edit)" },
  "grid.colMenu.triggerTitle": { zh: "「{label}」整列补提 / 重提操作", en: "Column extract actions for “{label}”" },
  "grid.colMenu.triggerAria": { zh: "打开「{label}」列操作菜单", en: "Open column actions for “{label}”" },
  "grid.colMenu.pendingBadgeTitle": { zh: "{n} 份文档未提取或定义已变更", en: "{n} doc(s) missing or schema changed" },
  "grid.colMenu.missingOrStale": { zh: "补提未提取 / 已变更文档 ({n} 份)", en: "Sync missing / changed ({n})" },
  "grid.colMenu.skipEdited": { zh: "重提本列（跳过已人工修改）", en: "Re-extract column (keep edited)" },
  "grid.colMenu.forceAll": { zh: "强制重提本列（全部覆盖）", en: "Force re-extract column (overwrite all)" },
  "grid.statusPending": { zh: "待", en: "…" },
  "grid.empty": { zh: "导入文档后可在此对比。", en: "Import documents to compare them here." },

  // 分割线 & 提示
  "resizer.aria": { zh: "拖拽调整分栏大小", en: "Drag to resize panes" },
  "resizer.title": { zh: "拖拽调整大小（双击重置）", en: "Drag to resize (double-click to reset)" },
  "pdf.boxClickTitle": { zh: "点击定位字段：{label} {coords}", en: "Click to locate field: {label} {coords}" },

  // Toast 反馈
  "toast.confirmed": { zh: "✓ 已人工确认该字段提取无误", en: "✓ Field confirmed" },
  "toast.restorePending": { zh: "部分文档加载失败，已保留校对记录。刷新页面可重试。", en: "Some PDFs failed to load. Your edits are kept. Reload to retry." },
  "toast.restored": { zh: "已恢复原提取值", en: "Original value restored" },
  "toast.verified": { zh: "✓ 已标记「{name}」核对完成", en: "✓ Marked “{name}” verified" },
  "toast.unverified": { zh: "已取消已核对标记", en: "Removed verified mark" },
  "toast.nextDoc": { zh: "✓ 已通过，切换至下一份：{name}", en: "✓ Approved, moved to: {name}" },
  "toast.allVerified": { zh: "全部文档已核对完成，可准备导出！", en: "All documents verified!" },
  "toast.allCleared": { zh: "当前所有低置信度告警均已处理完成！", en: "All low-confidence warnings resolved!" },
  "toast.jumpWarnDoc": { zh: "已跳转到含待复核项的文档：{name}", en: "Jumped to document with warnings: {name}" },
  "toast.splitReset": { zh: "已重置左右分栏比例", en: "Reset split pane ratio" },
  "toast.extractDone": { zh: "批量提取完成：成功 {ok}，失败 {fail}", en: "Batch extract done: {ok} succeeded, {fail} failed" },
  "toast.extractCancelled": { zh: "已取消未完成的提取任务（已完成结果已保留）", en: "Cancelled pending extractions (completed results kept)" },
  "toast.incrementalDone": { zh: "✓ 批量补提完成：成功更新 {ok} 份文档", en: "✓ Batch sync complete: {ok} doc(s) updated" },
  "toast.incrementalDoneWithFail": {
    zh: "批量补提完成：成功 {ok} 份，失败 {fail} 份（已有字段已保留）",
    en: "Batch sync done: {ok} updated, {fail} failed (existing fields kept)",
  },
  "toast.incrementalCancelled": {
    zh: "已取消剩余补提任务（已完成更新已保留）",
    en: "Cancelled remaining sync tasks (completed updates kept)",
  },
  "toast.incrementalAllSkippedEdited": {
    zh: "所有目标单元格均已人工修改，已跳过（如需覆盖请勾选覆盖开关或强制重提）",
    en: "Skipped: all target cells were manually edited (enable overwrite or force re-extract)",
  },
  "toast.columnNoEligible": { zh: "当前列没有可提取的文档", en: "No eligible documents to extract in this column" },
  "toast.columnMissingOrStaleNone": {
    zh: "当前列所有文档均已是最新提取结果",
    en: "All documents in this column are already up to date",
  },
  "toast.singleExtractDone": { zh: "✓ 提取完成，坐标已对齐", en: "✓ Extraction complete" },
  "toast.fieldExtractDone": { zh: "✓ 已重新提取「{label}」", en: "✓ Re-extracted “{label}”" },
  "toast.tuneFieldDone": {
    zh: "✓ 已更新「{label}」说明并完成重抽",
    en: "✓ Updated “{label}” instruction & re-extracted",
  },
  "toast.tuneFieldSavedDemo": {
    zh: "✓ 已更新「{label}」模板说明（离线 Demo 不调用真实 LLM 重抽）",
    en: "✓ Updated “{label}” template schema (live re-extract requires local mode)",
  },
  "toast.missingExtractDone": { zh: "✓ 已补提 {n} 个新字段", en: "✓ Extracted {n} new fields" },
  "toast.noParsedDocs": { zh: "没有可提取的已解析文档", en: "No parsed documents to extract" },
  "toast.templateError": { zh: "模板加载失败，请确认后端服务已启动", en: "Failed to load templates. Is the backend running?" },
  "toast.docTemplateChanged": { zh: "已将「{name}」分类切换为「{tpl}」", en: "Moved “{name}” to “{tpl}”" },
  "toast.docTemplateChangedReextract": {
    zh: "已将「{name}」分类切换为「{tpl}」，请点击「提取当前文档」",
    en: "Moved “{name}” to “{tpl}”. Click Extract to re-run.",
  },
  "toast.autoClassified": {
    zh: "已自动识别「{name}」为「{tpl}」",
    en: "Auto-classified “{name}” as “{tpl}”",
  },

  // 错误码（后端 error.code + 前端本地错误）
  "err.INVALID_REQUEST": { zh: "请求参数不合法", en: "Invalid request" },
  "err.DOC_NOT_FOUND": { zh: "文档不存在或已被删除", en: "Document not found or already removed" },
  "err.FILE_TOO_LARGE": { zh: "文件超过大小上限（默认 50 MB）", en: "File exceeds the size limit (50 MB by default)" },
  "err.UNSUPPORTED_FILE": { zh: "仅支持 PDF 文件", en: "Only PDF files are supported" },
  "err.PDF_PARSE_FAILED": { zh: "PDF 已损坏或被加密，无法解析", en: "PDF is corrupted or encrypted and cannot be parsed" },
  "err.SCHEMA_GEN_NO_TEXT": {
    zh: "样本中没有可读文字，请先识别文字或填写提取要求",
    en: "Sample has no readable text. Run recognition or enter instructions.",
  },
  "err.LLM_UPSTREAM_ERROR": { zh: "模型接口返回错误，请检查 Key 与地址", en: "The model API returned an error. Check your key and endpoint" },
  "err.LLM_TIMEOUT": { zh: "模型调用超时，请重试", en: "Model request timed out. Please retry" },
  "err.NETWORK_ERROR": { zh: "无法连接后端，请确认服务已启动", en: "Cannot reach the backend. Is the server running?" },
  "err.FILE_READ_FAILED": {
    zh: "浏览器无权读取该文件，请另存到普通本地目录后重新导入",
    en: "Browser cannot read this file. Save it to a local folder and re-import",
  },
  "err.UPLOAD_BLOCKED": {
    zh: "后端已运行，但文件上传被拦截或中断，请检查文件权限或安全软件后重试",
    en: "Backend is running, but the upload was blocked or reset. Check file permissions or security software",
  },
  "err.ABORTED": { zh: "已取消", en: "Cancelled" },
  "err.UNKNOWN": { zh: "未知错误", en: "Unknown error" },

  // 警告码
  "warn.NO_TEXT_LAYER": {zh:"第 {pages} 页没有原生文字。",en:"Page {pages} has no native text."},
  "warn.BLANK_PAGE": {zh:"第 {pages} 页为空白页。",en:"Page {pages} is blank."},
  "warn.CANCELLED": {zh:"第 {pages} 页识别已取消，可以重试。",en:"Recognition on page {pages} was cancelled. You can retry it."},
  "warn.OCR_NO_TEXT": {zh:"第 {pages} 页未读到文字，请检查页面方向。",en:"No text recognized on page {pages}. Check page orientation."},
  "warn.DAMAGED_TEXT": {zh:"第 {pages} 页原文可能有乱码，请对照图片。",en:"Page {pages} may have corrupted text. Check the original."},
  "warn.TEXT_CONFLICT": {zh:"第 {pages} 页同一位置有不同读数。",en:"Text sources disagree on page {pages}."},
  "warn.OCR_UNAVAILABLE": {zh:"第 {pages} 页识别不可用，请检查本地 OCR 安装。",en:"Cannot read page {pages}. Check your local OCR installation."},
  "warn.OCR_FAILED": {zh:"第 {pages} 页识别失败，请重试。",en:"Unable to read page {pages}. Retry this page."},
  "warn.OCR_INVALID_RESPONSE": {zh:"第 {pages} 页识别结果无效，请重试。",en:"Invalid response for page {pages}. Retry this page."},
  "warn.OCR_TIMEOUT": {zh:"第 {pages} 页识别超时，请缩小范围重试。",en:"Page {pages} timed out. Try a smaller area."},
  "warn.DOC_TRUNCATED": {
    zh: "文档过长，已截断后送入模型，部分内容可能未被提取",
    en: "Document was truncated before being sent to the model; some content may be missed",
  },
} satisfies Record<string, Entry>;

export type I18nKey = keyof typeof dict;

// ---- 语言状态（模块级单例 + 订阅） ----
function detectLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    /* localStorage 不可用时回退到浏览器语言 */
  }
  const nav = typeof navigator !== "undefined" ? navigator.language : "en";
  return nav.toLowerCase().startsWith("zh") ? "zh" : "en";
}

let currentLang: Lang = detectLang();
const listeners = new Set<() => void>();

function applyDocumentLang(lang: Lang) {
  if (typeof document !== "undefined") document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
}
applyDocumentLang(currentLang);

export function getLang(): Lang {
  return currentLang;
}

export function setLang(lang: Lang) {
  if (lang === currentLang) return;
  currentLang = lang;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    /* 忽略 */
  }
  applyDocumentLang(lang);
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

type Params = Record<string, string | number>;

function format(template: string, params?: Params): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? String(params[k]) : `{${k}}`));
}

export function translate(lang: Lang, key: I18nKey, params?: Params): string {
  return format(dict[key][lang], params);
}

function lookup(prefix: "err" | "warn", code: string): Entry | undefined {
  return (dict as Record<string, Entry>)[`${prefix}.${code}`];
}

/** 标准化 error.code 本地化；未知错误码回退显示后端 message（或原始字符串）。 */
export function localizeError(lang: Lang, codeOrMessage: string | undefined, fallbackMessage?: string): string {
  if (!codeOrMessage) return dict["err.UNKNOWN"][lang];
  const entry = lookup("err", codeOrMessage);
  if (entry) return entry[lang];
  return fallbackMessage || codeOrMessage;
}

export function hasErrorText(code: string): boolean {
  return lookup("err", code) !== undefined;
}

/** 标准化 warnings[].code 本地化；未知 code 回退 message。 */
export function localizeWarning(lang: Lang, w: Warning): string {
  const entry = lookup("warn", w.code);
  if (!entry) return w.message;
  return format(entry[lang], { pages: (w.pages ?? []).join(", ") });
}

export function useI18n() {
  const lang = useSyncExternalStore(subscribe, getLang, getLang);
  return {
    lang,
    setLang,
    t: (key: I18nKey, params?: Params) => translate(lang, key, params),
    err: (codeOrMessage: string | undefined, fallback?: string) => localizeError(lang, codeOrMessage, fallback),
    warn: (w: Warning) => localizeWarning(lang, w),
  };
}
