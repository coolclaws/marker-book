# 第 7 章 数学公式检测与 LaTeX 转换

> "Mathematics is the queen of the sciences." —— Carl Friedrich Gauss

学术论文和技术文档中的数学公式，是 PDF 转 Markdown 任务中最具挑战性的部分之一。与普通文本不同，数学公式拥有复杂的二维布局结构——上标、下标、分数线、积分号、矩阵等元素的空间关系决定了公式的语义。Marker 通过精心设计的 `EquationProcessor` 管线，将检测到的公式区域交给深度学习识别模型，最终转换为 MathML 格式并在渲染阶段输出为 LaTeX 字符串。本章将深入分析这一流程的每个环节。

## 7.1 公式处理的整体架构

在 Marker 的处理管线中，数学公式的处理分为两个阶段：

1. **检测阶段**：由上游的布局检测模型（基于 Surya）识别页面中的公式区域，将其标记为 `BlockTypes.Equation`（块级公式）或 `BlockTypes.TextInlineMath`（包含行内公式的文本块）。
2. **识别阶段**：`EquationProcessor`（位于 `marker/processors/equation.py`）负责将检测到的公式区域图像送入识别模型，获取 MathML 格式的输出，并进行后处理。

为什么要将检测和识别分为两个阶段？这是一个经典的工程权衡。检测模型需要处理整个页面图像，其任务是定位而非识别；识别模型则只需处理裁剪后的公式区域图像，可以使用更长的 token 序列来生成复杂的公式表示。这种分而治之的策略让每个模型都能专注于自己擅长的任务。

## 7.2 EquationProcessor 的实现

`EquationProcessor` 继承自 `BaseProcessor`（定义在 `marker/processors/__init__.py`），这是 Marker 所有处理器的基类。让我们逐步分析其实现。

### 7.2.1 类定义与配置参数

```python
class EquationProcessor(BaseProcessor):
    block_types: Annotated[
        Tuple[BlockTypes],
        "The block types to process.",
    ] = (BlockTypes.Equation,)
    model_max_length: Annotated[int, ...] = 1024
    equation_batch_size: Annotated[int, ...] = None
    disable_tqdm: Annotated[bool, ...] = False
    drop_repeated_text: Annotated[bool, ...] = False
```

`block_types` 声明了该处理器关注的 Block 类型——仅处理 `BlockTypes.Equation`，即块级数学公式。这个设计使得处理器职责单一，不会干涉其他类型的 Block。

`equation_batch_size` 默认为 `None`，这意味着系统会根据运行设备动态选择批大小。为什么这么设计？因为公式识别的序列长度远大于普通 OCR，GPU 显存消耗更高。`get_batch_size` 方法中可以看到，CUDA 设备使用 32 的批大小，而 MPS（Apple Silicon）和 CPU 则使用 6——这反映了不同硬件的显存/内存差异。

### 7.2.2 构造函数与依赖注入

```python
def __init__(self, recognition_model: RecognitionPredictor, config=None):
    super().__init__(config)
    self.recognition_model = recognition_model
```

`EquationProcessor` 通过构造函数接收一个 `RecognitionPredictor` 实例。这是 Surya 库提供的 OCR 识别模型，支持多种任务模式。为什么采用依赖注入而非在处理器内部创建模型？这有两个好处：第一，模型实例可以在多个处理器之间共享，避免重复加载权重；第二，便于测试时注入 mock 对象。

### 7.2.3 主处理流程

`__call__` 方法是处理器的入口点，其逻辑清晰地分为三步：收集、识别、回写。

**第一步：收集公式区域信息。** 遍历文档的每一页，找到所有 `Equation` 类型的 Block，记录它们的边界框（rescale 到高分辨率图像坐标系）和 Block ID。

```python
for page in document.pages:
    page_image = page.get_image(highres=True)
    page_size = page.polygon.width, page.polygon.height
    image_size = page_image.size
    # ... 收集 equation_boxes 和 equation_block_ids
```

这里调用 `page.get_image(highres=True)` 获取高分辨率页面图像。为什么不使用低分辨率图像？数学公式中的细节——如上下标的区分、相似符号（如 `ε` 和 `∈`）的辨别——对图像分辨率极为敏感。高分辨率图像虽然增加了计算成本，但显著提升了识别准确率。

坐标系转换通过 `block.polygon.rescale(page_size, image_size)` 完成。由于 PDF 的逻辑坐标系与渲染图像的像素坐标系不同，这一步将 Block 的逻辑边界框映射到图像的像素坐标，确保裁剪区域准确。

**第二步：批量识别。** 收集完所有公式区域后，调用 `get_latex_batched` 进行批量推理。

```python
predictions = self.get_latex_batched(images, equation_boxes)
```

批量处理是深度学习推理中的标准优化手段。将所有页面的公式区域汇总后一次性送入模型，可以充分利用 GPU 的并行计算能力，相比逐个处理大幅提升吞吐量。

**第三步：回写识别结果。** 将每个公式的识别结果经过 `fix_latex` 后处理后，写入对应 Block 的 `html` 字段。

```python
block.html = self.fix_latex(block_prediction)
```

### 7.2.4 批量推理的实现

`get_latex_batched` 方法揭示了与 Surya 识别模型的交互方式：

```python
predictions: List[OCRResult] = self.recognition_model(
    images=page_images,
    bboxes=bboxes,
    task_names=["ocr_with_boxes"] * len(page_images),
    recognition_batch_size=self.get_batch_size(),
    sort_lines=False,
    drop_repeated_text=self.drop_repeated_text,
    max_tokens=2048,
    max_sliding_window=2148,
)
```

几个关键参数值得注意：

- `task_names=["ocr_with_boxes"]`：告诉模型执行带有边界框的 OCR 任务，而非整页 OCR。模型将只识别指定 bbox 内的内容。
- `max_tokens=2048`：公式的 MathML 表示可能很长（复杂的多行公式），因此 token 上限设置为 2048，是普通 `model_max_length`（1024）的两倍。
- `max_sliding_window=2148`：启用滑动窗口机制处理超长输出，避免截断。
- `sort_lines=False`：公式区域通常只有一个"行"，无需排序。

## 7.3 LaTeX 后处理：fix_latex 方法

识别模型的原始输出可能包含各种格式问题，`fix_latex` 方法负责清理和标准化：

```python
def fix_latex(self, math_html: str):
    math_html = math_html.strip()
    soup = BeautifulSoup(math_html, "html.parser")
    opening_math_tag = soup.find("math")
    if not opening_math_tag:
        return ""
    opening_math_tag.attrs["display"] = "block"
    # ... 清理换行符、<br> 标签、Unicode 修复
```

这个方法的设计体现了防御性编程思想：

1. **空结果处理**：如果模型输出中没有 `<math>` 标签，直接返回空字符串，而非传播错误的格式。
2. **强制 block 显示**：设置 `display="block"`，确保块级公式始终以 display math 模式渲染。
3. **换行符清理**：模型有时会在 `<math>` 标签的开头或结尾输出 `\n`，使用正则表达式清理这些多余字符。
4. **HTML 实体修复**：调用 `ftfy` 库的 `fix_text` 进行 Unicode 修复和 HTML 实体反转义，处理模型输出中可能出现的编码问题。

## 7.4 公式的 Schema 定义

`marker/schema/blocks/equation.py` 定义了 `Equation` 块的数据模型：

```python
class Equation(Block):
    block_type: BlockTypes = BlockTypes.Equation
    html: str | None = None
    block_description: str = "A block math equation."
```

`Equation` 类继承自 `Block`，新增了 `html` 字段用于存储识别后的 MathML 内容。`block_description` 字段用于向 LLM 模型描述该块的语义，在需要 LLM 辅助处理时提供上下文信息。

`assemble_html` 方法负责在渲染阶段组装 HTML 输出：

```python
def assemble_html(self, document, child_blocks, parent_structure=None, block_config=None):
    if self.html:
        # 处理 Reference 类型的子块，然后包裹在 <p> 标签中
        html_out = super().assemble_html(document, child_ref_blocks, ...)
        html_out += f"<p block-type='{self.block_type}'>{self.html}</p>"
        return html_out
    else:
        template = super().assemble_html(document, child_blocks, ...)
        return f"<p block-type='{self.block_type}'>{template}</p>"
```

这里有一个重要的设计决策：当 `html` 字段存在时（即模型成功识别了公式），直接使用模型输出；当 `html` 为空时，回退到父类的默认组装逻辑，使用子块的文本内容。这种优雅降级策略确保了即使公式识别失败，输出中仍然有文本内容，不会出现空白区域。

## 7.5 行内公式与块级公式的区分

Marker 对行内公式（inline math）和块级公式（display math）采用不同的处理路径。行内公式被标记为 `BlockTypes.TextInlineMath`，其 schema 定义在 `marker/schema/blocks/inlinemath.py` 中。行内公式嵌入在文本段落中，由 OCR 模型直接输出带有 `<math>` 标签的内容。

在 Markdown 渲染阶段（`marker/renderers/markdown.py`），`Markdownify` 类的 `convert_math` 方法根据 `display` 属性区分两种公式：

```python
def convert_math(self, el, text, parent_tags):
    block = el.has_attr("display") and el["display"] == "block"
    if block:
        return "\n" + self.block_math_delimiters[0] + text.strip() + self.block_math_delimiters[1] + "\n"
    else:
        return " " + self.inline_math_delimiters[0] + text.strip() + self.inline_math_delimiters[1] + " "
```

默认配置中，行内公式使用 `$...$` 分隔符，块级公式使用 `$$...$$` 分隔符。这两组分隔符都是可配置的，用户可以根据目标渲染引擎的需求自定义——例如，某些系统使用 `\(...\)` 和 `\[...\]` 作为分隔符。

## 7.6 美元符号的转义处理

在 Markdown 中使用 `$` 作为数学公式分隔符时，文档中原有的美元符号会引发歧义。Marker 在 `marker/renderers/markdown.py` 中通过 `escape_dollars` 函数和自定义的 `escape` 方法来处理这个问题：

```python
def escape_dollars(text):
    return text.replace("$", r"\$")
```

同时，`Markdownify` 的 `process_text` 方法确保在 `<math>` 标签内部的文本不会被转义——因为这些文本是公式内容本身，其中的特殊字符应当保留原义。

## 7.7 表格中的公式处理

一个容易被忽视的细节是表格单元格中的公式。`get_formatted_table_text` 函数专门处理了这种情况：

```python
elif content.name == "math":
    text.append("$" + content.text + "$")
```

表格中的 `<math>` 标签被直接转换为行内公式格式，确保表格的 Markdown 渲染中公式能够正确显示。

## 本章小结

Marker 的数学公式处理管线体现了深度学习与传统软件工程的有机结合。`EquationProcessor` 作为核心处理器，通过批量推理优化性能，通过 `fix_latex` 方法进行鲁棒的后处理。Schema 层面的 `Equation` 和 `InlineMath` 类型实现了块级公式与行内公式的语义区分，而渲染层面的 `convert_math` 方法则将 MathML 中间表示转换为用户熟悉的 LaTeX 分隔符格式。整个设计遵循了检测-识别-后处理-渲染的清晰分层，每一层都有明确的职责和可配置的参数，为处理学术文档中复杂的数学公式提供了一个可靠的解决方案。
