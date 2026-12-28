# 本地文字识别的依赖和来源

CiteGrid 通过 Python 依赖安装以下组件。项目 Wheel 不复制这些组件的二进制包、模型或测试机器字体。首次安装需要能取得相应安装包，推理不需要下载模型。分发离线依赖集合时应保留原始 Wheel 及其中的许可和通知文件。

| 组件 | 来源和许可 | 实测安装位置或说明 |
|---|---|---|
| [RapidOCR 3.10.1](https://pypi.org/project/rapidocr/3.10.1/) | RapidAI，Apache-2.0 | `rapidocr-3.10.1.dist-info/licenses/LICENSE` |
| [检测、识别和方向模型](https://rapidai.github.io/RapidOCRDocs/latest/model_licenses/) | 上游 PaddleOCR，经 RapidOCR 转换成 ONNX，模型归百度及相应权利人所有，Apache-2.0 | 随 rapidocr 安装的 `PP-OCRv6_det_small.onnx`、`PP-OCRv6_rec_small.onnx`、`ch_ppocr_mobile_v2.0_cls_mobile.onnx`，未修改。该版本未见独立模型 NOTICE。资源摘要在 `ocr/local.py` |
| 识别字典 | 与上述识别模型一起提供 | 从 ONNX 模型元数据读取，探针读取 18,708 个条目，无独立下载 |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Microsoft，MIT | 1.32.0。包内 `onnxruntime/LICENSE`、`ThirdPartyNotices.txt`。[遥测开关](https://onnxruntime.ai/docs/api/python/api_summary.html)在 OCR 子进程导入运行库前设置 `ORT_DISABLE_TELEMETRY=1`，导入后调用 `disable_telemetry_events()` |
| [OpenCV headless](https://pypi.org/project/opencv-python-headless/) | OpenCV 及 Python 包的相应权利人 | 5.1.0.95，发行元数据标注 Apache 2.0。参见包内 `cv2/LICENSE.txt` 与 `cv2/LICENSE-3RD-PARTY.txt`。不重复安装 GUI 版 |
| [Pillow](https://github.com/python-pillow/Pillow) | MIT-CMU | 13.0.0，`pillow-13.0.0.dist-info/licenses/LICENSE` |
| 测试用字 | 系统既有字体 | 本机 Helvetica、Songti。其他环境见 `tests/v03_samples.py` 的回退。项目不分发字体 |

检测和识别使用包内资源的绝对只读路径。应用不启用逐框 180 度分类，方向由 EXIF、PDF 本身和用户的视图与识别旋转决定。完整上游许可见 [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) 和安装包中的许可文件。技术参考包括 [安装方式](https://rapidai.github.io/RapidOCRDocs/latest/install_usage/rapidocr/install/)与[推理输出](https://rapidai.github.io/RapidOCRDocs/latest/install_usage/rapidocr/usage/)。

项目保留 Python ≥3.10 声明。Python 3.10 选用 ONNX Runtime 1.23.2、Pillow 12.3.0，Intel Mac 选用 1.23.2。不同 CPU、操作系统和 Python 组合需有对应的上游 Wheel。版本解析不等同于在该平台运行验证。
