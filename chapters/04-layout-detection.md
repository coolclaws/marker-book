# 第 4 章 版面检测模型（surya layout）

> "The eye sees only what the mind is prepared to comprehend." — Robertson Davies

## 4.1 版面检测：从像素到语义

如果将 PDF 转换比作人类阅读文档的过程，那么版面检测就是"看一眼页面，大致了解哪里是标题、哪里是正文、哪里是表格"的那一步。人类在阅读任何文档之前，都会无意识地完成这个过程——我们的视觉系统能够瞬间识别页面的布局结构。Marker 通过 Surya 的版面检测模型赋予计算机同样的能力。

版面检测位于 Marker 处理流水线的 Builder 层，由 `marker/builders/layout.py` 中的 `LayoutBuilder` 类实现。它的任务是：给定一个 PDF 页面的图像，识别其中所有有意义的区域，并为每个区域标注类型和边界。

### 为什么版面检测如此关键？

版面检测的结果直接决定了后续所有处理步骤的质量。如果一个表格被误判为普通文本，TableProcessor 就不会处理它，最终输出中的表格数据会变成杂乱的文本行。如果一个数学公式被遗漏，EquationProcessor 同样无法将其转换为 LaTeX。可以说，版面检测是整个流水线中 **错误传播效应最强** 的环节——它的误差会被后续所有步骤放大。

## 4.2 Surya 版面检测模型

Surya 是 Vik Paruchuri 开发的文档理解模型套件，其中的版面检测模型基于目标检测（Object Detection）架构。与通用目标检测模型（如 YOLO、Faster R-CNN）不同，Surya 的模型专门针对文档场景训练，能够识别文档中特有的元素类型。

### 模型的输入与输出

**输入**：页面的低分辨率图像。LayoutBuilder 通过 Provider 的 `get_image()` 方法获取页面图像，使用 `highres=False` 参数请求低分辨率版本。

**为什么使用低分辨率？** 版面检测不需要看清每个字符——它只需要理解页面的宏观布局。使用低分辨率图像可以显著减少内存占用和推理时间，同时基本不影响检测精度。文档布局的特征（文本块的形状、表格的线条、图片的轮廓）在低分辨率下依然清晰可见。这是一个重要的工程权衡——在精度和性能之间找到最优平衡点。

**输出**：对于每个页面，模型返回一组检测结果，每个结果包含：
- **边界框（Bounding Box）**：定义区域的矩形坐标，通常以多边形（polygon）形式表示
- **类型标签（Label）**：区域的语义类型
- **置信度分数（Confidence Score）**：模型对自己预测的信心程度
- **Top-K 分布**：前 K 个最可能的类型及其概率，用于下游分析

## 4.3 Block 类型体系

Surya 版面检测模型能够识别十多种文档元素类型，这些类型与 `marker/schema/blocks/` 目录中定义的 Block 类一一对应：

### 文本类

- **Text**（`text.py`）：最常见的正文文本块，构成文档的主体内容。
- **SectionHeader**（`sectionheader.py`）：章节标题，包括各级标题（h1-h6）。标题的层级在后续的 SectionHeaderProcessor 中通过字体大小分析确定。
- **Caption**（`caption.py`）：图片或表格的说明文字，通常出现在视觉元素的上方或下方。
- **Footnote**（`footnote.py`）：脚注文本，通常位于页面底部，字号较小。
- **Reference**（`reference.py`）：参考文献条目，常见于论文的末尾部分。
- **PageHeader / PageFooter**（`pageheader.py` / `pagefooter.py`）：页眉和页脚，包含页码、文档标题等重复出现的信息。

### 结构类

- **Table**（`table.py`）：表格区域，后续由 TableProcessor 进一步解析行列结构。
- **TableCell**（`tablecell.py`）：表格单元格，作为 Table 的子元素。
- **ListItem**（`listitem.py`）：列表项，后续由 StructureBuilder 将连续的列表项合并为 ListGroup。
- **TOC**（`toc.py`）：目录区域。

### 视觉类

- **Figure**（`figure.py`）：图表（含数据的图形，如折线图、柱状图等）。
- **Picture**（`picture.py`）：纯图片（照片、示意图等），与 Figure 的区别在于 Picture 不包含结构化数据。
- **Handwriting**（`handwriting.py`）：手写内容区域。

### 特殊类

- **Equation**（`equation.py`）：独立的数学公式块（display math）。
- **InlineMath**（`inlinemath.py`）：内联数学公式，嵌入在文本行中。
- **Code**（`code.py`）：代码块，通常使用等宽字体。
- **ComplexRegion**（`complexregion.py`）：无法明确分类的复杂区域，通常包含混合内容。
- **Form**（`form.py`）：表单区域，包含输入字段、复选框等。

### 为什么定义这么多 Block 类型？

这是 **类型精确性（Type Precision）** 与 **系统复杂度** 之间的权衡。更细粒度的类型区分允许后续 Processor 针对每种类型采用最合适的处理策略。例如，Table 和 Text 虽然都包含文字，但处理方式截然不同——Table 需要识别行列结构，Text 只需合并为段落。如果把它们统一标记为"内容块"，就无法进行差异化处理。

同时，每个 Block 类型都有自己的 schema 定义（在 `marker/schema/blocks/` 对应文件中），可以携带类型特定的属性。例如，TableCell 有行号（row）和列号（column）属性，SectionHeader 有标题层级属性，这些属性对于正确渲染输出至关重要。

## 4.4 LayoutBuilder 的实现细节

让我们深入 `marker/builders/layout.py` 的代码实现：

### 配置参数

LayoutBuilder 暴露了几个关键的可调参数：

- **`layout_batch_size`**：控制模型推理的批大小。默认值根据 GPU 类型智能选择——CUDA GPU 通常使用较大的批大小以充分利用并行计算能力，MPS（Apple Silicon）和 CPU 使用较小的值以避免内存溢出。
- **`force_layout_block`**：一个调试/测试参数，强制将所有区域标记为指定的类型，绕过模型推理。
- **`expand_block_types`**：指定哪些类型的区域需要进行边界扩展。
- **`max_expand_frac`**：边界扩展的最大比例，默认为 5%。

### 核心流程

LayoutBuilder 的执行分为三个阶段：

**阶段一：模型推理**。`surya_layout()` 方法调用 Surya 的版面检测模型：

```python
layout_results = self.layout_model(
    [p.get_image(highres=False) for p in pages],
    batch_size=int(self.get_batch_size()),
)
```

模型一次性处理一批页面图像，返回每个页面的检测结果。批量处理是深度学习推理的标准优化手段——将多个输入打包在一起处理，可以充分利用 GPU 的并行计算能力，比逐个处理快得多。

**阶段二：坐标转换与校正**。模型返回的边界框使用模型内部的坐标系（通常与输入图像的像素坐标对应）。但 Marker 的内部处理使用 Provider 的坐标系（与 PDF 页面的物理坐标对应）。因此需要进行坐标缩放转换：

```
模型坐标 × (Provider 页面尺寸 / 模型输入尺寸) = Provider 坐标
```

此外，`fit_to_bounds()` 函数确保所有边界框都在页面范围之内——模型偶尔会产生超出页面边界的预测，这些需要被裁剪。

**阶段三：边界扩展**。某些类型的区域（由 `expand_block_types` 参数指定）的边界会被适当扩大。这是因为版面检测模型的边界预测通常偏紧——模型倾向于预测一个刚好包围内容的最小框，但实际上内容可能有一些像素"溢出"到框外。

边界扩展的算法考虑了周围区域的存在：

1. 计算当前区域与相邻区域之间的最小间距
2. 根据可用空间和 `max_expand_frac` 参数计算允许的最大扩展量
3. 按比例扩展边界框，但不超过可用空间的一半（避免与相邻区域重叠）

这种自适应扩展策略比固定像素扩展更加鲁棒——在区域稀疏处可以大胆扩展，在区域密集处保持克制。

## 4.5 从检测结果到 Block 实例

LayoutBuilder 将模型的检测结果转换为 Marker schema 中的 Block 实例。这个过程涉及几个关键步骤：

**类型映射**：Surya 模型输出的类型标签（字符串形式）需要映射到 `marker/schema/blocks/` 中定义的 Python 类。例如，模型输出的 "Table" 标签映射到 `marker.schema.blocks.table.Table` 类，"SectionHeader" 映射到 `marker.schema.blocks.sectionheader.SectionHeader` 类。这种映射关系在 Block 类型注册表中维护。

**Block 实例化**：对于每个检测结果，LayoutBuilder 创建对应类型的 Block 实例，填充边界框（polygon）、置信度和 top-k 分布等属性。

**页面集成**：新创建的 Block 实例被添加到对应页面的 Block 列表中。此时的 Block 还只有位置和类型信息，文本内容将由后续的 LineBuilder 和 OcrBuilder 填充。

### 置信度与 Top-K 的用途

模型不仅输出最可能的类型，还保留了前 K 个候选类型及其概率分布。这些信息在下游处理中有重要用途：

- **后处理校正**：如果一个区域被标记为 Text，但 top-k 中 Table 的概率也很高，后续处理器可以结合其他特征（如是否检测到表格线）来做二次判断。
- **调试分析**：当转换结果不理想时，开发者可以检查 top-k 分布来理解模型的决策过程。
- **阈值过滤**：可以根据置信度阈值过滤低质量的检测结果。

## 4.6 与其他 Builder 的协作

LayoutBuilder 通常是第一个执行的 Builder，但它的输出需要与其他 Builder 配合才能构建完整的文档结构：

**与 LineBuilder 的关系**：LayoutBuilder 确定了页面的区域划分，LineBuilder 则将 Provider 提取的文本行分配到这些区域中。LineBuilder 通过计算每个文本行与各个区域的空间交集（intersection），判断该行属于哪个区域。对于跨越多个区域的文本行，LineBuilder 会根据字符级坐标进行精确分割。

**与 OcrBuilder 的关系**：LayoutBuilder 的输出告诉 OcrBuilder 每个区域的类型和位置。OcrBuilder 只对那些缺少文本内容的区域执行 OCR——如果一个区域已经被 LineBuilder 成功填充了文本，就不需要浪费算力进行 OCR。

**与 StructureBuilder 的关系**：StructureBuilder 在 LayoutBuilder 和 LineBuilder 之后执行，负责建立 Block 之间的层级关系。例如，将 Caption Block 与相邻的 Table/Figure Block 合并为一个组，将连续的 ListItem Block 合并为 ListGroup。

## 4.7 版面检测的局限与应对

即使是最先进的深度学习模型，版面检测也并非万无一失。以下是常见的挑战及 Marker 的应对策略：

**重叠区域**：当文本环绕图片时，文本区域和图片区域可能有重叠。Marker 通过优先级规则处理重叠——视觉元素（Figure、Picture）通常优先于文本区域。

**极小区域**：非常小的版面元素（如上标、注释标记等）可能低于模型的检测阈值。Marker 通过字体分析等后处理手段来补偿这些遗漏。

**非标准布局**：某些文档使用极其非标准的布局（如杂志封面、艺术排版等），这些超出了模型训练数据的覆盖范围。Marker 提供了 `ComplexRegion` 类型作为兜底——任何无法明确分类的区域都标记为 ComplexRegion，可以通过 LLM 增强处理器进行进一步分析。

**跨页元素**：某些表格或图片可能跨越多个页面。当前版面检测是逐页进行的，跨页元素的处理由后续的 Processor（如 LLMTableProcessor）负责，通过分析相邻页面的对应区域来进行合并。

## 本章小结

本章深入剖析了 Marker 的版面检测机制。`LayoutBuilder`（`marker/builders/layout.py`）调用 Surya 的版面检测模型，在低分辨率页面图像上识别十多种文档元素类型，输出每个区域的边界框、类型标签和置信度分布。这些检测结果经过坐标转换、边界校正和自适应扩展后，被实例化为 `marker/schema/blocks/` 中定义的 Block 对象。25 种细粒度的 Block 类型使得后续 Processor 能够针对每种内容类型采用最合适的处理策略。版面检测作为流水线中错误传播效应最强的环节，其结果的质量直接决定了最终转换的精度——这也是 Marker 选择使用专门训练的深度学习模型而非启发式规则的根本原因。在下一章中，我们将探讨如何确定这些检测出的区域之间的阅读顺序。
