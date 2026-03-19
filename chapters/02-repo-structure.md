# 第 2 章 Repo 结构与处理流程

> "Any intelligent fool can make things bigger and more complex. It takes a touch of genius — and a lot of courage — to move in the opposite direction." — E.F. Schumacher

## 2.1 目录总览

打开 Marker 的代码仓库，首先映入眼帘的是清晰的模块化目录结构。每个顶层目录都承担着明确的职责，这种组织方式让开发者能够快速定位到感兴趣的功能模块。让我们逐一审视：

```
marker/
├── builders/          # 文档结构构建器
│   ├── __init__.py    # BaseBuilder 基类定义
│   ├── document.py    # DocumentBuilder — 组装完整文档
│   ├── layout.py      # LayoutBuilder — 版面检测
│   ├── line.py        # LineBuilder — 文本行合并
│   ├── ocr.py         # OcrBuilder — OCR 文本识别
│   └── structure.py   # StructureBuilder — 层级结构构建
├── config/            # 配置文件
├── converters/        # 转换器入口
│   └── pdf.py         # PdfConverter — 主转换流水线
├── extractors/        # 数据提取器
├── processors/        # 内容处理器（约 27 个）
│   ├── table.py       # 表格处理
│   ├── equation.py    # 公式处理
│   ├── code.py        # 代码块处理
│   └── ...
├── providers/         # 数据源提供者
│   └── pdf.py         # PdfProvider — PDF 文本提取
├── renderers/         # 输出渲染器
├── schema/            # 数据模型定义
│   ├── document.py    # Document 顶层模型
│   └── blocks/        # 25 种 Block 类型定义
├── scripts/           # 命令行脚本
├── services/          # 外部服务集成（LLM 等）
├── utils/             # 工具函数
├── models.py          # 模型加载与管理
├── settings.py        # 全局设置
├── logger.py          # 日志配置
├── output.py          # 输出格式处理
└── util.py            # 通用工具函数
```

### 为什么这么设计？

这种目录结构反映了 **领域驱动设计（Domain-Driven Design）** 的思想。每个目录代表一个有界上下文（Bounded Context），内部高内聚、外部低耦合。例如，`builders/` 目录中的所有模块都围绕"构建文档结构"这一核心概念展开，`processors/` 目录中的所有模块都围绕"处理特定内容类型"展开。这种组织方式的好处是：当你需要修改表格处理逻辑时，你知道应该去 `processors/table.py` 查看；当你需要理解版面检测的集成方式时，`builders/layout.py` 就是你的目标文件。

## 2.2 核心架构：四层流水线

Marker 的处理架构可以概括为四个层次，数据依次流经每一层：

```
Provider（数据提取）
    ↓
Builder（结构构建）
    ↓
Processor（内容处理）
    ↓
Renderer（格式渲染）
```

这四层之间通过统一的 Document 模型进行数据传递。每一层接收 Document 对象，对其进行修改或增强，然后传递给下一层。让我们深入理解每一层的职责。

### 2.2.1 Provider 层：原始数据提取

Provider 是整个流水线的数据源。它的职责是从原始文件中提取尽可能多的底层信息，包括：

- 文本内容及其在页面上的位置坐标
- 字体名称、大小、粗体/斜体等格式信息
- 字符级别的边界框（bounding box）
- 页面尺寸和图像渲染

`marker/providers/pdf.py` 中的 `PdfProvider` 是最重要的 Provider 实现。它使用 `pdftext` 库（也是 Vik Paruchuri 开发的）来解析 PDF 底层数据。Provider 层不关心文档的逻辑结构——它只负责忠实地提取原始数据。

**为什么要单独抽象 Provider 层？** 因为 Marker 支持多种输入格式（PDF、图片、DOCX、PPTX 等），每种格式的底层数据提取方式完全不同。通过 Provider 抽象，上层的 Builder 和 Processor 不需要知道数据来自哪种格式，只需要通过统一的接口获取文本、坐标和图像即可。当需要支持新格式时，只需实现新的 Provider 类。

### 2.2.2 Builder 层：文档结构构建

Builder 层是深度学习模型与文档结构之间的桥梁。`marker/builders/` 目录下有五个 Builder，它们按照特定顺序依次执行：

1. **LayoutBuilder**（`layout.py`）：调用 Surya 的版面检测模型，识别页面中的各种区域（标题、正文、表格、图片等），为每个区域生成类型标签和边界框。这是整个流程中最关键的一步——后续所有处理都依赖于版面检测的结果。

2. **LineBuilder**（`line.py`）：将 Provider 提取的字符和文本片段合并为逻辑行。PDF 中的文本通常以细碎的 span 形式存在，LineBuilder 根据位置关系将它们组合成完整的文本行，并将文本行分配到 LayoutBuilder 检测到的各个区域中。这个文件有 14,162 字节，是 builders 中代码量最大的，反映了行合并逻辑的复杂性。

3. **OcrBuilder**（`ocr.py`）：对于缺少文本层的区域（如扫描页面或图片型 PDF），OcrBuilder 调用 Surya 的 OCR 模型从页面图像中识别文本。这个模块有 17,339 字节，是整个 builders 目录中最大的文件，因为 OCR 涉及大量的质量检测、后处理和回退逻辑。

4. **DocumentBuilder**（`document.py`）：将前面各 Builder 的输出组装成完整的 Document 对象，建立页面和 Block 之间的包含关系。

5. **StructureBuilder**（`structure.py`）：对 Document 的结构进行后处理优化，包括：将标题（caption）与对应的表格/图片分组、将连续的列表项（list item）合并为列表组（ListGroup）、将未成组的列表项降级为普通文本。

### 2.2.3 Processor 层：内容精处理

Processor 层是流水线中最"厚"的一层，`PdfConverter` 默认配置了约 27 个 Processor，按顺序依次执行。每个 Processor 针对特定的内容类型或处理需求：

```python
# 来自 marker/converters/pdf.py 的处理器列表（简化）
default_processors = (
    OrderProcessor,          # 阅读顺序排序
    LineMergeProcessor,      # 跨行文本合并
    CodeProcessor,           # 代码块识别与格式化
    EquationProcessor,       # 数学公式转 LaTeX
    TableProcessor,          # 表格结构识别
    SectionHeaderProcessor,  # 章节标题层级确定
    TextProcessor,           # 文本清理与格式化
    LLMTableProcessor,       # LLM 增强的表格处理
    LLMFormProcessor,        # LLM 增强的表单处理
    LLMComplexRegionProcessor,  # LLM 处理复杂区域
    LLMImageDescriptionProcessor,  # LLM 生成图片描述
    BlankPageProcessor,      # 空白页移除
    DebugProcessor,          # 调试信息输出
    # ... 更多处理器
)
```

**为什么要用这么多 Processor？** 这是 **单一职责原则（Single Responsibility Principle）** 的体现。每个 Processor 只关心一件事：`TableProcessor` 只处理表格，`EquationProcessor` 只处理公式。这种设计使得每个模块的逻辑保持简洁，易于理解和测试。同时，Processor 的顺序可以配置——用户可以通过 `processor_list` 参数自定义处理器列表，添加、移除或重新排序处理步骤。

值得注意的是，部分 Processor 带有 `LLM` 前缀。这些是可选的 LLM 增强处理器，默认使用 Google Gemini 服务。当用户启用 `--use_llm` 选项时，这些处理器会调用 LLM 来提升表格格式化、图片描述、复杂区域理解等任务的效果。不启用时，这些处理器会自动跳过。

### 2.2.4 Renderer 层：输出格式化

Renderer 层负责将 Document 的内部表示转换为最终的输出格式。Marker 内置了多种 Renderer：

- **MarkdownRenderer**：生成 Markdown 格式输出（默认）
- **HTMLRenderer**：生成 HTML 格式输出
- **JSONRenderer**：生成结构化 JSON 输出

Renderer 遍历 Document 树中的每个 Block，根据 Block 类型调用对应的渲染方法。例如，Table Block 在 Markdown Renderer 中渲染为 Markdown 表格语法，在 HTML Renderer 中渲染为 `<table>` 标签。

## 2.3 Schema 层：数据模型

`marker/schema/` 目录定义了贯穿整个流水线的数据模型，是理解 Marker 内部工作方式的关键。

### Document 模型

`marker/schema/document.py` 中定义的 `Document` 类是整个系统的核心数据结构：

```python
class Document(BaseModel):
    filepath: str                           # 源文件路径
    pages: List[PageGroup]                  # 页面列表
    block_type: BlockTypes                  # 块类型标识
    table_of_contents: List[TocItem] | None # 目录
    debug_data_path: str | None             # 调试数据路径
```

Document 提供了丰富的导航方法：`get_block()` 根据 ID 获取任意 Block，`get_page()` 获取指定页面，`get_next_block()` 和 `get_prev_block()` 实现顺序遍历，`contained_blocks()` 按类型筛选所有 Block。

### Block 类型系统

`marker/schema/blocks/` 目录定义了 25 种 Block 类型，覆盖了文档中可能出现的所有元素：

| 类别 | Block 类型 |
|------|-----------|
| 结构元素 | `base.py`（基类）、`basetable.py`（表格基类） |
| 文本内容 | `text.py`、`caption.py`、`footnote.py`、`reference.py`、`listitem.py` |
| 视觉元素 | `figure.py`、`picture.py`、`handwriting.py` |
| 数学与代码 | `equation.py`、`inlinemath.py`、`code.py` |
| 页面布局 | `pageheader.py`、`pagefooter.py`、`sectionheader.py`、`toc.py` |
| 特殊类型 | `complexregion.py`、`form.py`、`table.py`、`tablecell.py` |

每个 Block 类型都继承自 `base.py` 中的基类，包含位置信息（polygon）、内容数据和类型特定的属性。这种基于继承的类型系统既保证了统一的接口，又允许每种类型携带特有的数据。

### 为什么采用树形文档模型？

Document → Page → Block 的层级结构是对真实文档结构的自然映射。一篇文档包含多个页面，每个页面包含多个内容块。通过树形结构，系统可以：

- 高效地按页面分组处理（版面检测、OCR 等通常以页为单位）
- 保留元素之间的空间关系和包含关系
- 支持嵌套结构（如表格中包含文本行，文本行中包含内联公式）
- 在渲染时自然地递归遍历

## 2.4 主流程详解：从 PDF 到 Markdown

了解了各模块的职责后，让我们跟踪一次完整的 PDF 转换流程。入口点在 `marker/converters/pdf.py` 的 `PdfConverter.__call__()` 方法：

**第一步：文件准备**。`filepath_to_str()` 上下文管理器统一处理输入源——无论是文件路径还是 `BytesIO` 对象，都被标准化为临时文件路径。

**第二步：构建文档**。`build_document()` 方法依次执行：
1. 根据文件扩展名确定 Provider 类（PDF 文件使用 `PdfProvider`）
2. 创建 `LayoutBuilder`、`LineBuilder`、`OcrBuilder` 等 Builder 实例
3. 通过 `DocumentBuilder` 将各 Builder 的输出组装为 `Document` 对象
4. 运行 `StructureBuilder` 进行结构优化（标题分组、列表合并等）
5. 按顺序执行所有 Processor

**第三步：渲染输出**。调用 Renderer（默认为 `MarkdownRenderer`）遍历 Document 树，为每个 Block 生成对应格式的文本。

**第四步：返回结果**。输出包含渲染后的文本内容、提取的图片、页面元数据等信息。

## 2.5 模型加载与共享

`marker/models.py` 中的 `create_model_dict()` 函数负责加载所有深度学习模型。模型通过 `artifact_dict` 参数在 `PdfConverter` 初始化时传入，并在整个流水线中共享。这种设计避免了模型的重复加载——当批量处理多个文件时，模型只需加载一次。

```python
from marker.converters.pdf import PdfConverter
from marker.models import create_model_dict

# 模型加载一次
artifact_dict = create_model_dict()

# 复用模型处理多个文件
converter = PdfConverter(artifact_dict=artifact_dict)
result1 = converter("file1.pdf")
result2 = converter("file2.pdf")
```

## 本章小结

本章详细梳理了 Marker 项目的目录结构和处理流程。Marker 采用四层流水线架构——Provider（数据提取）、Builder（结构构建）、Processor（内容处理）、Renderer（格式渲染），数据通过统一的 Document 模型在各层之间流转。`marker/schema/` 定义了包含 25 种 Block 类型的树形文档模型，`marker/converters/pdf.py` 中的 `PdfConverter` 作为主编排者串联整个流程。这种模块化设计使得每个组件可以独立开发和测试，同时通过清晰的接口约定保证系统整体的一致性。理解了这个全局架构之后，我们将在后续章节中逐一深入每个关键模块的实现细节。
