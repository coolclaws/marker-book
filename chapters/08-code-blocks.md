# 第 8 章 代码块识别

> "Any fool can write code that a computer can understand. Good programmers write code that humans can understand." —— Martin Fowler

技术文档、编程教材和 API 手册中大量包含代码片段。这些代码块有着与普通文本截然不同的排版特征：等宽字体、精确的缩进层次、语法关键词。在 PDF 中，代码块的原始信息被"扁平化"为一系列带有位置坐标的字形（glyph），缩进信息隐含在字符的水平坐标中。Marker 的 `CodeProcessor`（位于 `marker/processors/code.py`）通过巧妙的几何计算，从这些低级坐标信息中恢复出人类可读的代码格式。

## 8.1 代码块处理的挑战

PDF 格式天然不适合表示代码。与 HTML 的 `<pre>` 标签或 Markdown 的围栏代码块不同，PDF 中没有"代码块"这一语义概念。PDF 只知道：在坐标 (x, y) 处、使用字体 F、以大小 S 渲染字符 C。

这带来了几个核心挑战：

1. **缩进恢复**：Python 代码的语义依赖于缩进，但 PDF 中的缩进只是字符的 x 坐标偏移。如何从像素级的偏移量推算出正确的空格数？
2. **行的连续性**：PDF 的文本提取可能将一个逻辑行拆分为多个 Span（例如语法高亮时不同颜色的关键词），需要正确地拼接。
3. **代码区域的识别**：哪些文本属于代码块，哪些是普通段落？这依赖上游的布局检测模型。

## 8.2 CodeProcessor 的设计

`CodeProcessor` 位于 `marker/processors/code.py`，其设计极为精简——整个类不到 40 行代码，但每一行都经过深思熟虑。

### 8.2.1 类结构

```python
class CodeProcessor(BaseProcessor):
    block_types = (BlockTypes.Code, )

    def __call__(self, document: Document):
        for page in document.pages:
            for block in page.contained_blocks(document, self.block_types):
                self.format_block(document, block)
```

处理器只关注 `BlockTypes.Code` 类型的 Block。`__call__` 方法遍历文档的每一页，对每个代码块调用 `format_block` 方法。

为什么不像 `EquationProcessor` 那样进行批量处理？因为代码块的格式化是纯几何计算，不涉及深度学习推理，计算量极小。逐个处理代码块不会成为性能瓶颈，而且代码更加简洁明了。

### 8.2.2 缩进恢复算法

`format_block` 方法是 `CodeProcessor` 的核心，它实现了一个基于字符宽度估算的缩进恢复算法。

**第一步：计算基准参数。**

```python
min_left = 9999  # will contain x-coord of column 0
total_width = 0
total_chars = 0

contained_lines = block.contained_blocks(document, (BlockTypes.Line,))
for line in contained_lines:
    min_left = min(line.polygon.bbox[0], min_left)
    total_width += line.polygon.width
    total_chars += len(line.raw_text(document))

avg_char_width = total_width / max(total_chars, 1)
```

这段代码做了三件事：

1. **找到最左侧的 x 坐标**（`min_left`）：这代表代码块的"列 0"位置，即没有缩进的基准线。
2. **计算所有行的总宽度和总字符数**：用于估算平均字符宽度。
3. **计算平均字符宽度**（`avg_char_width`）：这是缩进恢复的关键参数。

为什么使用平均字符宽度而非固定值？虽然代码通常使用等宽字体，但不同 PDF 生成工具可能使用不同的字体和字号。通过实际测量每个代码块的字符宽度，算法可以适应各种 PDF 的排版参数。`max(total_chars, 1)` 防止了除零错误——这种防御性编程在处理异常 PDF 时尤为重要。

**第二步：逐行重建缩进。**

```python
code_text = ""
is_new_line = False
for line in contained_lines:
    text = line.raw_text(document)
    if avg_char_width == 0:
        prefix = ""
    else:
        total_spaces = int((line.polygon.bbox[0] - min_left) / avg_char_width)
        prefix = " " * max(0, total_spaces)

    if is_new_line:
        text = prefix + text

    code_text += text
    is_new_line = text.endswith("\n")

block.code = code_text.rstrip()
```

核心公式是：`total_spaces = int((line.polygon.bbox[0] - min_left) / avg_char_width)`

这行代码的含义是：当前行的左边界相对于基准线（列 0）的偏移量，除以平均字符宽度，得到应该添加的空格数。使用 `int()` 向下取整，是因为多一个空格通常比少一个空格的危害更大——Python 中多余的空格会改变代码结构。

`is_new_line` 标志的设计也很巧妙：只有在换行之后才添加缩进前缀。这处理了一个重要的边界情况——当 PDF 文本提取将一行代码拆分为多个 Line 对象（但逻辑上仍是同一行）时，不会错误地添加缩进。

最后，`code_text.rstrip()` 去除尾部的空白字符，保持输出的整洁。

## 8.3 Code 块的 Schema 定义

`marker/schema/blocks/code.py` 定义了 `Code` 块的数据模型：

```python
class Code(Block):
    block_type: BlockTypes = BlockTypes.Code
    code: str | None = None
    html: str | None = None
    block_description: str = "A programming code block."

    def assemble_html(self, document, child_blocks, parent_structure, block_config):
        if self.html:
            return self.html
        code = self.code or ""
        return f"<pre>{html.escape(code)}</pre>"
```

`Code` 类有两个可选的内容字段：`code` 和 `html`。为什么需要两个？这是为了支持不同的内容来源：

- `code` 字段存储 `CodeProcessor` 从 PDF 坐标恢复的纯文本代码。
- `html` 字段存储可能由 LLM 模型直接生成的 HTML 格式代码（例如带语法高亮的代码）。

`assemble_html` 方法的优先级逻辑是：如果有 `html`，直接使用（这通常是 LLM 处理的结果，质量更高）；否则，将 `code` 字段包裹在 `<pre>` 标签中。注意使用了 `html.escape(code)` 对代码内容进行 HTML 转义，防止代码中的 `<`、`>` 等字符被解释为 HTML 标签。

## 8.4 从布局检测到代码块标记

代码块的识别发生在 `CodeProcessor` 之前的布局检测阶段。Marker 使用 Surya 的布局检测模型对每一页进行分析，输出包含不同 `BlockTypes` 的区域标注。当模型识别到一个区域具有代码块的视觉特征时——等宽字体的一致间距、规则的行排列、可能的背景色或边框——它会将该区域标记为 `BlockTypes.Code`。

布局检测模型的输出存储在每个 Block 的 `top_k` 字段中，记录了该区域最可能的类型及其置信度。例如，一个代码块可能被标记为 `{BlockTypes.Code: 0.92, BlockTypes.Text: 0.05, ...}`，表示模型以 92% 的置信度认为这是一个代码块。

这种基于深度学习的检测方法相比传统的启发式规则（如"检测到等宽字体就认为是代码"）具有更好的鲁棒性。例如，某些 PDF 可能在正文中也使用等宽字体，或者代码块使用了非等宽字体的语法高亮，纯启发式方法在这些场景下容易出错。

## 8.5 代码块在 Markdown 中的渲染

`Code` 块在中间表示中生成 `<pre>` 标签的 HTML。在 Markdown 渲染阶段（`marker/renderers/markdown.py`），`Markdownify` 类继承自 `markdownify` 库的 `MarkdownConverter`，该库内置了将 `<pre>` 标签转换为 Markdown 围栏代码块的逻辑。

转换后的 Markdown 输出形如：

````
```
def hello():
    print("Hello, World!")
```
````

`Markdownify` 类的 `process_text` 方法中有一个重要的处理：

```python
def process_text(self, el, parent_tags=None):
    text = six.text_type(el) or ""
    if not el.find_parent("pre"):
        text = re_whitespace.sub(" ", text)
    if not el.find_parent(["pre", "code", "kbd", "samp", "math"]):
        text = self.escape(text)
    return text
```

这段代码确保了两个关键行为：

1. `<pre>` 标签内的文本不会被执行空白字符规范化（`re_whitespace.sub`）。代码块中的空格和换行有语义意义，必须原样保留。
2. `<pre>` 和 `<code>` 标签内的文本不会被转义。代码中的特殊字符（如 `*`、`_`、`$`）在 Markdown 中有特殊含义，但在代码块中应当保持原义。

## 8.6 语言检测的现状

当前版本的 Marker 在生成围栏代码块时，不附带语言标识符。即输出 `` ``` `` 而非 `` ```python ``。为什么做出这个决定？

语言检测本身是一个有一定难度的任务。虽然存在启发式方法（如检测关键词 `def`、`class` 推断 Python，检测 `{`、`}` 的使用模式推断 C/Java），但这些方法的准确率不够稳定。特别是在短代码片段中，不同语言的语法可能高度相似。错误的语言标签可能导致语法高亮错乱，反而降低可读性。

此外，PDF 中的代码块可能是伪代码、配置文件、命令行输出等非编程语言内容，强制进行语言分类可能引入噪声。Marker 的设计哲学是"不确定时不猜测"，宁可输出一个没有语言标签的代码块，也不输出一个错误的标签。

如果用户需要语言检测功能，可以在 Marker 的输出基础上进行后处理，使用专门的语言检测工具（如 `guesslang` 或 `linguist`）来补充这一信息。

## 8.7 边界情况与鲁棒性

`CodeProcessor` 的实现考虑了多种边界情况：

**空代码块**：当 `total_chars` 为 0 时，`avg_char_width` 通过 `max(total_chars, 1)` 避免除零错误，同时 `total_width / 1 = total_width`，这是一个合理的近似值。

**零宽度字符**：`avg_char_width == 0` 时直接跳过缩进计算，使用空前缀。这防止了在异常 PDF（例如隐藏文本层）中出现的除零错误。

**负缩进**：`max(0, total_spaces)` 确保缩进空格数不会为负。这可能发生在行的左边界因 PDF 渲染精度问题略微超出 `min_left` 的情况下。

**多行拼接**：`is_new_line` 标志确保只在逻辑换行处添加缩进，避免同一行被拆分为多个 Line 对象时产生错误缩进。

## 8.8 与 LLM 模式的协同

在 Marker 的 LLM 增强模式下，代码块的处理可能有所不同。当启用 LLM 处理时，代码块的内容可能直接由大语言模型生成，存储在 `html` 字段中。此时 `CodeProcessor` 的几何计算结果（`code` 字段）作为备选方案存在。

`Code.assemble_html` 方法中 `html` 字段的优先级高于 `code` 字段的设计，正是为了支持这种双路径处理模式。LLM 可能能更好地识别代码的语言、修复 OCR 错误、甚至恢复因 PDF 渲染损失的字符。

## 本章小结

`CodeProcessor` 是 Marker 中最精简的处理器之一，但其设计体现了对 PDF 代码块处理的深刻理解。通过计算平均字符宽度和行左边界偏移量，它从像素级的坐标信息中恢复出人类可读的缩进结构。`Code` 块的 schema 设计通过 `code` 和 `html` 双字段支持了传统几何计算和 LLM 增强两种处理路径。在 Markdown 渲染阶段，`Markdownify` 的文本处理逻辑确保了代码块内容的空白字符和特殊字符不被错误地规范化或转义。整个管线的设计遵循了"简单、鲁棒、可降级"的原则，为技术文档中代码块的准确提取提供了可靠的支撑。
