"""Pydantic data contracts and unified error definitions for CiteGrid."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_serializer

FieldType = Literal["String", "Number", "Date", "List"]
ExportFormat = Literal["xlsx", "csv", "json"]
Lang = Literal["zh", "en"]
BBox = tuple[float, float, float, float]
FieldScalarOrList = str | int | float | list[str] | None


class CiteGridError(Exception):
    """Domain exception rendered in the unified `{ "error": { "code", "message" } }` contract."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorDetail


class WarningItem(BaseModel):
    code: str
    message: str
    pages: list[int] | None = None

    @model_serializer
    def _serialize(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "code": self.code,
            "message": self.message,
        }
        if self.pages is not None:
            data["pages"] = self.pages
        return data


class PageDimension(BaseModel):
    page: int = Field(ge=1)
    width: float = Field(gt=0)
    height: float = Field(gt=0)


class Block(BaseModel):
    block_id: str
    page: int = Field(ge=1)
    text: str
    bbox: BBox


class ParseResponse(BaseModel):
    doc_id: str
    filename: str
    engine: Literal["pymupdf"] = "pymupdf"
    parse_ms: int = Field(ge=0)
    page_count: int = Field(ge=1)
    warnings: list[WarningItem] = Field(default_factory=list)
    pages: list[PageDimension]
    blocks: list[Block]


class DeleteDocumentResponse(BaseModel):
    deleted: bool = True
    doc_id: str


class SchemaField(BaseModel):
    key: str = Field(min_length=1)
    label: str = Field(min_length=1)
    type: FieldType
    desc: str = ""
    label_en: str | None = None
    desc_en: str | None = None


class TemplatePreset(BaseModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    name_en: str = Field(min_length=1)
    fields_schema: list[SchemaField] = Field(alias="schema", serialization_alias="schema")

    model_config = ConfigDict(populate_by_name=True)


class TemplatesResponse(BaseModel):
    templates: list[TemplatePreset]


class Citation(BaseModel):
    page: int = Field(ge=1)
    block_id: str = Field(min_length=1)
    bbox: BBox


class LLMConfig(BaseModel):
    base_url: str = ""
    model: str = Field(min_length=1)
    api_key: str | None = ""

    @field_validator("model")
    @classmethod
    def _validate_model_not_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("model 不能为空")
        return cleaned


class ExtractRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    doc_id: str = Field(min_length=1)
    fields_schema: list[SchemaField] = Field(alias="schema", serialization_alias="schema", min_length=1)
    llm_config: LLMConfig


class ExtractedFieldResult(BaseModel):
    value: FieldScalarOrList = None
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    not_found: bool = False
    needs_review: bool = False
    warning: str | None = None
    citations: list[Citation] = Field(default_factory=list)


class ExtractResponse(BaseModel):
    doc_id: str
    model: str
    extract_ms: int = Field(ge=0)
    warnings: list[WarningItem] = Field(default_factory=list)
    fields: dict[str, ExtractedFieldResult] = Field(default_factory=dict)


BUILTIN_TEMPLATES: tuple[TemplatePreset, ...] = (
    TemplatePreset(
        id="invoice",
        name="电子发票",
        name_en="Invoice",
        schema=[
            SchemaField(
                key="invoice_no",
                label="发票号码",
                label_en="Invoice No.",
                type="String",
                desc="右上角 8-20 位数字发票编号",
                desc_en="8-20 digit invoice number or code",
            ),
            SchemaField(
                key="issue_date",
                label="开票日期",
                label_en="Issue Date",
                type="Date",
                desc="YYYY-MM-DD 格式开票日期",
                desc_en="Invoice issue date in YYYY-MM-DD format",
            ),
            SchemaField(
                key="buyer",
                label="购买方名称",
                label_en="Buyer",
                type="String",
                desc="付款公司抬头",
                desc_en="Full legal name of the buyer / billed company",
            ),
            SchemaField(
                key="seller",
                label="销售方名称",
                label_en="Seller",
                type="String",
                desc="收款/开票公司完整名称",
                desc_en="Full legal name of the issuing seller / vendor",
            ),
            SchemaField(
                key="item_summary",
                label="项目明细摘要",
                label_en="Item Summary",
                type="String",
                desc="核心商品或服务名称",
                desc_en="Primary goods or service description",
            ),
            SchemaField(
                key="order_ref",
                label="关联订单/合同号",
                label_en="Order / Contract Ref",
                type="String",
                desc="备注区订单号或合同编号（可选）",
                desc_en="Optional PO, order, or contract reference in remarks",
            ),
            SchemaField(
                key="total_amount",
                label="价税合计（元）",
                label_en="Total Amount",
                type="Number",
                desc="最终含税应付总金额",
                desc_en="Final tax-inclusive total payable amount",
            ),
        ],
    ),
    TemplatePreset(
        id="paper",
        name="学术论文",
        name_en="Academic Paper",
        schema=[
            SchemaField(
                key="title",
                label="论文标题",
                label_en="Paper Title",
                type="String",
                desc="完整英文或中文论文标题",
                desc_en="Full paper title",
            ),
            SchemaField(
                key="authors",
                label="核心作者 / 机构",
                label_en="Authors & Affiliation",
                type="String",
                desc="第一作者与所属实验室",
                desc_en="Lead authors and affiliated laboratory or institution",
            ),
            SchemaField(
                key="method",
                label="核心方法",
                label_en="Core Method",
                type="String",
                desc="提出的新架构与关键工程机制",
                desc_en="Proposed architecture and key technical mechanisms",
            ),
            SchemaField(
                key="dataset",
                label="评测数据集",
                label_en="Datasets",
                type="List",
                desc="实验使用的基准数据集",
                desc_en="Benchmark datasets used in experimental evaluation",
            ),
            SchemaField(
                key="key_result",
                label="关键指标提升",
                label_en="Key Results",
                type="String",
                desc="主表核心量化精度与延迟结果",
                desc_en="Primary quantitative accuracy and latency metrics",
            ),
        ],
    ),
    TemplatePreset(
        id="resume",
        name="个人简历",
        name_en="Resume",
        schema=[
            SchemaField(
                key="candidate_name",
                label="候选人姓名",
                label_en="Candidate Name",
                type="String",
                desc="简历顶部主姓名",
                desc_en="Full name of the candidate at the top of the resume",
            ),
            SchemaField(
                key="target_role",
                label="应聘岗位",
                label_en="Target Role",
                type="String",
                desc="求职意向或目标职位",
                desc_en="Desired job title or target role",
            ),
            SchemaField(
                key="years_exp",
                label="工作年限",
                label_en="Years of Experience",
                type="String",
                desc="总全职研发/业务年限",
                desc_en="Total years of full-time professional experience",
            ),
            SchemaField(
                key="education",
                label="最高学历 / 院校",
                label_en="Education",
                type="String",
                desc="学校、专业与学位",
                desc_en="Highest degree, major, and university",
            ),
            SchemaField(
                key="core_skills",
                label="核心技术栈",
                label_en="Core Skills",
                type="List",
                desc="主要编程语言与框架",
                desc_en="Primary programming languages, frameworks, and tools",
            ),
            SchemaField(
                key="highlight_project",
                label="代表项目成果",
                label_en="Highlight Project",
                type="String",
                desc="最核心的项目量化业务结果",
                desc_en="Most impactful project and its quantified business outcome",
            ),
            SchemaField(
                key="expected_salary",
                label="期望薪资",
                label_en="Expected Salary",
                type="String",
                desc="候选人标注的期望月薪/年包（可选）",
                desc_en="Optional expected monthly or annual compensation",
            ),
        ],
    ),
)


def get_builtin_templates() -> list[TemplatePreset]:
    """Return deep copies of the 3 built-in bilingual schema templates (`invoice`, `paper`, `resume`)."""
    return [tpl.model_copy(deep=True) for tpl in BUILTIN_TEMPLATES]


class ExportFieldResult(BaseModel):
    value: FieldScalarOrList = None
    original_value: FieldScalarOrList = None
    edited: bool = False
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    not_found: bool = False
    needs_review: bool = False
    warning: str | None = None
    citations: list[Citation] = Field(default_factory=list)


class ExportDocument(BaseModel):
    doc_id: str = ""
    filename: str = Field(min_length=1)
    verified: bool = False
    fields: dict[str, ExportFieldResult] = Field(default_factory=dict)


class ExportRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    format: ExportFormat
    lang: Lang = "zh"
    include_citations: bool = False
    verified_only: bool = False
    fields_schema: list[SchemaField] = Field(alias="schema", serialization_alias="schema")
    documents: list[ExportDocument]
