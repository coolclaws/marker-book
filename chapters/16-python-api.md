# 第 16 章 Python API

> "API 设计是一门艺术，好的 API 让正确的用法显而易见，错误的用法难以实现。" —— Joshua Bloch

虽然 CLI 工具为终端用户提供了便捷的交互方式，但对于需要将 PDF 转换集成到自动化流水线、Web 应用或数据处理系统中的开发者而言，Python API 才是真正的核心接口。Marker 的 API 设计遵循了"简单用法极简，复杂用法可控"的原则，提供了从三行代码完成转换到深度定制处理流水线的完整能力梯度。本章将详细剖析 Marker 的公开 API 表面、Converter 类体系、配置系统以及高级集成模式。

## 16.1 最简使用：三行代码完成转换

Marker 的 Python API 设计得足够简洁，最基本的使用只需三行代码：

```python
from marker.converters.pdf import PdfConverter
from marker.models import create_model_dict

converter = PdfConverter(artifact_dict=create_model_dict())
rendered = converter("path/to/document.pdf")
```

这段代码背后发生了什么？

1. `create_model_dict()` 加载所有必需的深度学习模型（版面分析、OCR、表格识别等），返回一个模型字典
2. `PdfConverter` 接收模型字典，初始化完整的转换流水线
3. `converter()` 调用执行转换，返回渲染后的结果对象

返回的 `rendered` 对象是一个 Pydantic BaseModel 实例，包含转换后的文本内容、元数据和提取的图像。根据默认配置，文本内容为 Markdown 格式。

为什么将模型加载和 Converter 初始化分开？这是一个深思熟虑的设计决策。模型加载是一个重量级操作（通常需要 10-30 秒，消耗数 GB 内存），而 Converter 实例的创建则是轻量级的。通过分离这两个步骤：

- 同一个模型字典可以被多个 Converter 实例共享
- 在处理多个文件时，模型只需加载一次
- 不同类型的 Converter（PDF、Table、OCR）可以共用同一组模型

```python
# 模型复用示例
models = create_model_dict()
pdf_converter = PdfConverter(artifact_dict=models)
table_converter = TableConverter(artifact_dict=models)

# 处理多个文件，模型只加载一次
for pdf_file in pdf_files:
    result = pdf_converter(pdf_file)
```

## 16.2 Converter 类体系

Marker 的 Converter 类体系采用了经典的**模板方法模式**（Template Method Pattern），以 `BaseConverter` 为基类，派生出多个专用转换器。

### BaseConverter 基类

`marker/converters/__init__.py` 中定义的 `BaseConverter` 是所有转换器的基础。它提供了两个核心能力：

**依赖解析**：`resolve_dependencies()` 方法通过反射（inspect）机制自动解析类构造函数的参数依赖。当创建 Builder、Processor 或 Renderer 实例时，系统自动注入 `config` 和模型字典中的对应模型。

```python
def resolve_dependencies(self, cls):
    init_signature = inspect.signature(cls.__init__)
    parameters = init_signature.parameters
    resolved_kwargs = {}
    for param_name, param in parameters.items():
        if param_name == 'self':
            continue
        elif param_name == 'config':
            resolved_kwargs[param_name] = self.config
        elif param.name in self.artifact_dict:
            resolved_kwargs[param_name] = self.artifact_dict[param_name]
    return cls(**resolved_kwargs)
```

为什么使用反射而非显式的依赖注入容器？Marker 的依赖关系相对简单——主要是 config 和各种模型。使用反射可以避免引入额外的 DI 框架，同时保持代码的直观性。当添加新的 Processor 时，只需在构造函数中声明需要的模型参数，系统会自动注入。

**处理器初始化**：`initialize_processors()` 方法接受处理器类列表，实例化每个处理器，并特殊处理 LLM 类处理器——将所有简单 LLM 处理器合并到一个 `LLMSimpleBlockMetaProcessor` 中批量执行，减少 LLM API 调用次数。

### PdfConverter

`marker/converters/pdf.py` 中的 `PdfConverter` 是功能最完整的转换器，也是大多数用户的首选。它定义了一个包含 29 个处理器的默认流水线：

```python
class PdfConverter(BaseConverter):
    default_processors = (
        OrderProcessor,
        BlockRelabelProcessor,
        LineMergeProcessor,
        CodeProcessor,
        EquationProcessor,
        TextProcessor,
        ListProcessor,
        # ... LLM 处理器 ...
        TableProcessor,
        SectionHeaderProcessor,
        ReferenceProcessor,
        BlankPageProcessor,
    )
```

`PdfConverter` 的构造函数接受以下关键参数：

| 参数 | 类型 | 说明 |
|-----|------|------|
| `config` | `dict` 或 `BaseModel` | 配置字典或 Pydantic 模型 |
| `artifact_dict` | `dict` | 模型字典（来自 `create_model_dict()`） |
| `processor_list` | `list` | 自定义处理器列表（覆盖默认） |
| `renderer` | `class` | 渲染器类（覆盖默认） |
| `llm_service` | `class` | LLM 服务类 |

`PdfConverter` 的核心方法是 `build_document()` 和 `__call__()`：

- `build_document(filepath)` 负责从文件构建完整的 Document 对象，包括版面分析、行构建、OCR 和所有处理器的执行
- `__call__(filepath)` 是对外接口，调用 `build_document()` 后使用 Renderer 生成最终输出

`__call__` 还支持 `BytesIO` 输入，这对于从内存中处理 PDF（如 Web 上传场景）非常方便：

```python
from io import BytesIO

with open("document.pdf", "rb") as f:
    pdf_bytes = BytesIO(f.read())

result = converter(pdf_bytes)
```

### TableConverter

`marker/converters/table.py` 中的 `TableConverter` 继承自 `PdfConverter`，专门优化了表格提取场景。它只使用表格相关的处理器（`TableProcessor`、`LLMTableProcessor` 等），并且在构建文档时过滤掉非表格类型的 block。

```python
class TableConverter(PdfConverter):
    default_processors = (
        TableProcessor,
        LLMTableProcessor,
        LLMTableMergeProcessor,
        LLMFormProcessor,
        LLMComplexRegionProcessor,
    )
    converter_block_types = (
        BlockTypes.Table,
        BlockTypes.Form,
        BlockTypes.TableOfContents,
    )
```

为什么需要专门的 TableConverter？因为在某些应用场景中（如财报解析、科研数据提取），用户只关心表格内容。使用 `TableConverter` 可以跳过文本处理、公式识别等不必要的步骤，显著提升处理速度。同时，通过 `disable_ocr = True` 设置，还能进一步减少计算开销。

### OCRConverter

`marker/converters/ocr.py` 中的 `OCRConverter` 专注于纯 OCR 场景。它强制启用 OCR 模式并使用 `OCRJSONRenderer` 输出带有字符级边界框的 JSON 结果：

```python
class OCRConverter(PdfConverter):
    default_processors = (EquationProcessor,)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.config["force_ocr"] = True
        self.renderer = OCRJSONRenderer
```

### ExtractionConverter

`marker/converters/extraction.py` 中的 `ExtractionConverter` 是最高级的转换器，它结合 LLM 实现结构化数据提取。用户可以定义 Pydantic Schema，`ExtractionConverter` 会从 PDF 中提取符合该 Schema 的结构化数据。

## 16.3 配置系统

Marker 的 Python API 配置通过字典或 `ConfigParser` 传递：

```python
# 方式一：直接传递配置字典
config = {
    "force_ocr": True,
    "page_range": [0, 5, 6, 7, 8, 9, 10],
    "output_format": "json",
    "disable_image_extraction": True,
}
converter = PdfConverter(config=config, artifact_dict=models)

# 方式二：通过 ConfigParser（通常用于 CLI 场景）
from marker.config.parser import ConfigParser
config_parser = ConfigParser(cli_options)
converter = PdfConverter(
    config=config_parser.generate_config_dict(),
    artifact_dict=models,
)
```

配置字典中的键直接对应各个组件（Provider、Builder、Processor、Renderer）的属性名。`assign_config()` 工具函数（定义在 `marker/util.py`）负责将配置值分发到对应的组件实例。

为什么使用字典而非 Pydantic 模型作为配置接口？因为不同的组件需要不同的配置子集，使用字典避免了定义一个巨大的全局配置 Schema。组件自行从字典中提取需要的值，这种"松耦合"的配置方式使得添加新组件时不需要修改全局配置定义。

## 16.4 输出格式与结果处理

`PdfConverter.__call__()` 返回的结果类型取决于配置的 Renderer：

**Markdown 输出**（默认）：
```python
result = converter("document.pdf")
print(result.markdown)  # Markdown 文本
print(result.metadata)  # 文档元数据
for name, image in result.images.items():
    image.save(f"images/{name}")  # 保存提取的图像
```

**JSON 输出**：返回树形结构的文档对象，包含页面、块、行等层次信息，每个块附带边界框坐标和类型标注。

**HTML 输出**：类似 Markdown 但使用 HTML 标签，适合 Web 展示。

**Chunks 输出**：将文档树展平为块列表，每个块包含完整的 HTML 内容。这是为 RAG 场景专门设计的格式。

`marker/output.py` 中的 `save_output()` 和 `text_from_rendered()` 函数负责将渲染结果持久化到文件系统：

```python
from marker.output import save_output

rendered = converter("document.pdf")
save_output(rendered, output_dir="./output", fname_base="document")
```

## 16.5 自定义处理器流水线

高级用户可以通过自定义处理器列表来定制转换流水线：

```python
from marker.processors.table import TableProcessor
from marker.processors.equation import EquationProcessor
from marker.processors.text import TextProcessor

# 只使用特定的处理器
converter = PdfConverter(
    artifact_dict=models,
    processor_list=[TableProcessor, EquationProcessor, TextProcessor],
)
```

甚至可以编写自定义处理器并注入到流水线中：

```python
from marker.processors import BaseProcessor

class CustomProcessor(BaseProcessor):
    def __call__(self, document):
        for page in document.pages:
            # 自定义处理逻辑
            pass

converter = PdfConverter(
    artifact_dict=models,
    processor_list=PdfConverter.default_processors + (CustomProcessor,),
)
```

这种可插拔的处理器架构是 Marker 扩展性的核心。每个处理器只负责一个特定的任务（如表格识别、公式处理、代码块检测），通过组合不同的处理器集合，可以构建出适合各种场景的转换流水线。

## 16.6 LLM 服务集成

当启用 LLM 增强模式时，需要配置 LLM 服务：

```python
from marker.services.gemini import GeminiService

converter = PdfConverter(
    artifact_dict=models,
    llm_service=GeminiService,
    config={"use_llm": True},
)
```

Marker 支持三种 LLM 后端：

- **Google Gemini**（默认）：通过 `google-genai` 库调用
- **Ollama**：本地运行的开源模型
- **Claude**：通过 Anthropic API 调用

LLM 服务主要用于提升表格跨页合并、内联数学公式格式化、表单字段提取等复杂场景的准确率。

## 16.7 Provider 注册机制

`marker/providers/registry.py` 中的 `provider_from_filepath()` 函数根据文件扩展名自动选择合适的 Provider：

```python
from marker.providers.registry import provider_from_filepath

# 自动选择 Provider
provider_cls = provider_from_filepath("document.pdf")  # -> PdfProvider
provider_cls = provider_from_filepath("image.png")     # -> ImageProvider
provider_cls = provider_from_filepath("doc.docx")      # -> 对应的 Provider
```

Marker 支持的格式包括 PDF、图像（PNG/JPG）、PPTX、DOCX、XLSX、HTML 和 EPUB。每种格式由 `marker/providers/` 目录下对应的 Provider 类处理。

## 16.8 错误处理模式

在生产环境中，健壮的错误处理至关重要：

```python
import logging

logger = logging.getLogger("marker")

models = create_model_dict()
converter = PdfConverter(artifact_dict=models)

for pdf_file in pdf_files:
    try:
        result = converter(pdf_file)
        save_output(result, output_dir, os.path.basename(pdf_file))
    except Exception as e:
        logger.error(f"Failed to process {pdf_file}: {e}")
        continue
```

建议在循环处理多个文件时使用 try-except 包装，确保单个文件的失败不会中断整个处理流程。Marker 的 `marker/logger.py` 模块提供了统一的日志配置接口。

## 16.9 与异步框架的集成

Marker 的转换过程是 CPU/GPU 密集型的同步操作。在 Web 应用中使用时，建议通过线程池或进程池异步执行：

```python
import asyncio
from concurrent.futures import ProcessPoolExecutor

executor = ProcessPoolExecutor(max_workers=2)

async def convert_pdf_async(filepath: str):
    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(executor, converter, filepath)
    return result
```

`marker/scripts/server.py` 中的 FastAPI 服务器就是这种模式的参考实现。

## 本章小结

本章详细介绍了 Marker 的 Python API 设计。核心 API 围绕 `create_model_dict()`（模型加载）和 Converter 类体系（`PdfConverter`、`TableConverter`、`OCRConverter`、`ExtractionConverter`）构建，定义在 `marker/converters/` 目录下。

关键设计决策包括：模型加载与 Converter 创建的分离支持模型复用；基于反射的依赖解析简化了组件实例化；字典配置的松耦合方式便于扩展；可插拔的处理器和渲染器架构提供了极高的定制灵活性。这些设计使得 Marker 既能以三行代码完成基本转换，也能作为复杂文档处理系统的核心组件深度集成。
