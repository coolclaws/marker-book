# 第 11 章 Markdown 生成器

> "Simplicity is the ultimate sophistication." —— Leonardo da Vinci

经过布局检测、OCR 识别、公式处理、代码格式化、标题层级推断等一系列步骤后，文档的中间表示已经包含了丰富的结构化信息。最后一步，是将这些信息转化为人类可读的 Markdown 文本。Marker 的 `MarkdownRenderer`（位于 `marker/renderers/markdown.py`）并非简单地拼接字符串，而是设计了一个"先 HTML 后 Markdown"的两阶段渲染架构，通过自定义的 `Markdownify` 转换器精确控制每种 Block 类型的输出格式。

## 11.1 渲染架构总览

Marker 的渲染管线分为三层：

1. **Block 渲染层**：每个 Block 类的 `assemble_html` 方法将自身内容转换为 HTML 片段。
2. **HTML 组装层**：`HTMLRenderer`（`marker/renderers/html.py`）递归遍历文档树，将所有 Block 的 HTML 片段组装为一个完整的 HTML 文档。
3. **Markdown 转换层**：`MarkdownRenderer` 继承 `HTMLRenderer`，利用 `Markdownify` 类将 HTML 文档转换为 Markdown 文本。

为什么采用"先 HTML 后 Markdown"的策略，而非直接将 Block 渲染为 Markdown？这个设计决策有几个重要的考量：

1. **HTML 是更通用的中间表示**：HTML 可以表达 Markdown 的所有结构（标题、列表、表格、代码块），还能表达 Markdown 不支持的结构（如 `rowspan`/`colspan` 的复杂表格）。
2. **复用现有工具链**：`markdownify` 是一个成熟的 HTML-to-Markdown 转换库，不需要从头实现 Markdown 生成逻辑。
3. **多格式输出**：相同的 HTML 中间表示可以被不同的渲染器消费——`HTMLRenderer` 直接输出 HTML，`MarkdownRenderer` 转换为 Markdown，`JSONRenderer` 提取结构化数据。这是经典的策略模式（Strategy Pattern）的应用。

## 11.2 MarkdownRenderer 的实现

### 11.2.1 类定义与配置

```python
class MarkdownRenderer(HTMLRenderer):
    page_separator: Annotated[str, ...] = "-" * 48
    inline_math_delimiters: Annotated[Tuple[str], ...] = ("$", "$")
    block_math_delimiters: Annotated[Tuple[str], ...] = ("$$", "$$")
    html_tables_in_markdown: Annotated[bool, ...] = False
```

`MarkdownRenderer` 继承自 `HTMLRenderer`，新增了四个 Markdown 特有的配置参数：

- `page_separator`：页面分隔符，默认为 48 个连字符。在分页输出模式下，用于标记不同页面的边界。
- `inline_math_delimiters` 和 `block_math_delimiters`：数学公式的分隔符，默认使用 LaTeX 风格的 `$` 和 `$$`。用户可以根据目标渲染引擎自定义（如 `\(...\)` 和 `\[...\]`）。
- `html_tables_in_markdown`：是否以原始 HTML 格式输出表格。某些复杂表格（带合并单元格）难以用 Markdown 语法表达，开启此选项可以保留 HTML 表格。

### 11.2.2 核心渲染流程

```python
def __call__(self, document: Document) -> MarkdownOutput:
    document_output = document.render(self.block_config)
    full_html, images = self.extract_html(document, document_output)
    markdown = self.md_cls.convert(full_html)
    markdown = cleanup_text(markdown)
    # ... 分页标记处理
    return MarkdownOutput(markdown=markdown, images=images, metadata=...)
```

流程分为四步：

1. `document.render(self.block_config)`：触发整个文档树的递归渲染，每个 Block 调用自己的 `assemble_html` 方法，生成 `BlockOutput` 树。
2. `self.extract_html(document, document_output)`：继承自 `HTMLRenderer`，递归遍历 `BlockOutput` 树，解析 `content-ref` 标签（Block 间的引用），处理图像提取，组装完整 HTML。
3. `self.md_cls.convert(full_html)`：使用自定义的 `Markdownify` 类将 HTML 转换为 Markdown。
4. `cleanup_text(markdown)`：清理多余的空行（将 3 个以上连续换行压缩为 2 个）。

### 11.2.3 md_cls 属性

```python
@property
def md_cls(self):
    return Markdownify(
        self.paginate_output,
        self.page_separator,
        heading_style="ATX",
        bullets="-",
        escape_misc=False,
        escape_underscores=True,
        escape_asterisks=True,
        escape_dollars=True,
        sub_symbol="<sub>",
        sup_symbol="<sup>",
        inline_math_delimiters=self.inline_math_delimiters,
        block_math_delimiters=self.block_math_delimiters,
        html_tables_in_markdown=self.html_tables_in_markdown
    )
```

每次调用时创建一个新的 `Markdownify` 实例（通过 `@property` 装饰器）。为什么不复用实例？因为 `MarkdownConverter` 在转换过程中可能会修改内部状态，新实例确保了每次转换的独立性。

配置参数的选择体现了对 Markdown 生态的深入理解：

- `heading_style="ATX"`：使用 `#` 号风格的标题，这是最通用的 Markdown 标题语法。
- `bullets="-"`：列表使用 `-` 而非 `*` 或 `+`，这是最常见的约定。
- `escape_misc=False`：不转义杂项特殊字符，避免过度转义导致输出难以阅读。
- `escape_underscores=True` 和 `escape_asterisks=True`：转义 `_` 和 `*`，防止它们被误解为斜体/粗体标记。
- `escape_dollars=True`：转义 `$`，防止与数学公式分隔符冲突。
- `sub_symbol="<sub>"` 和 `sup_symbol="<sup>"`：上下标保留 HTML 标签，因为标准 Markdown 不支持上下标语法。

## 11.3 Markdownify 类的自定义转换

`Markdownify` 类继承自 `markdownify` 库的 `MarkdownConverter`，通过覆写 `convert_*` 系列方法来自定义不同 HTML 元素的 Markdown 输出。

### 11.3.1 段落处理：convert_p

```python
def convert_p(self, el, text, parent_tags):
    hyphens = r"-—¬"
    has_continuation = el.has_attr("class") and "has-continuation" in el["class"]
    if has_continuation:
        block_type = BlockTypes[el["block-type"]]
        if block_type in [BlockTypes.TextInlineMath, BlockTypes.Text]:
            if regex.compile(rf".*[\p{{Ll}}|\d][{hyphens}]\s?$", regex.DOTALL).match(text):
                return regex.split(rf"[{hyphens}]\s?$", text)[0]
            return f"{text} "
        if block_type == BlockTypes.ListGroup:
            return f"{text}"
    return f"{text}\n\n" if text else ""
```

这个方法处理了跨页文本连续性的问题——一个段落可能跨越两页。当 `<p>` 标签带有 `has-continuation` 类时，表示这个段落在下一页继续。处理逻辑包括：

1. **连字符处理**：如果段落以连字符（`-`、`—`、`¬`）结尾，说明是单词的跨页断行，去掉连字符并直接拼接下一页的文本。
2. **普通文本续接**：如果不是连字符，在末尾添加空格而非两个换行，使得前后两页的文本在输出中形成连续段落。
3. **列表续接**：列表项的续接不需要额外的空格或换行。

`regex` 库（而非标准 `re`）的使用是因为需要支持 Unicode 属性（`\p{Ll}` 匹配任何小写字母），这对于处理多语言文档至关重要。

### 11.3.2 数学公式处理：convert_math

```python
def convert_math(self, el, text, parent_tags):
    block = el.has_attr("display") and el["display"] == "block"
    if block:
        return "\n" + self.block_math_delimiters[0] + text.strip() + self.block_math_delimiters[1] + "\n"
    else:
        return " " + self.inline_math_delimiters[0] + text.strip() + self.inline_math_delimiters[1] + " "
```

根据 `<math>` 标签的 `display` 属性区分块级和行内公式，应用相应的分隔符。行内公式前后加空格，避免分隔符与相邻文字粘连。

### 11.3.3 表格处理：convert_table

表格处理是 `Markdownify` 中最复杂的方法，超过 80 行代码。它需要处理 HTML 表格的 `rowspan` 和 `colspan` 属性，将二维的 HTML 表格结构转换为 Markdown 的管道符（`|`）格式。

核心算法是构建一个二维 `grid` 数组：

```python
grid = [[None for _ in range(total_cols)] for _ in range(total_rows)]
```

然后遍历每个 `<tr>` 和 `<td>`/`<th>`，根据 `rowspan` 和 `colspan` 填充 `grid`。合并单元格的区域用空字符串填充，保持表格的列对齐。

为什么不直接使用 `markdownify` 库的默认表格处理？因为默认实现不支持 `rowspan` 和 `colspan`，而学术论文和技术文档中的表格经常使用合并单元格。Marker 的实现虽然不能完美还原所有合并单元格的视觉效果（Markdown 语法本身不支持合并单元格），但能尽可能保留表格的内容完整性。

`get_formatted_table_text` 辅助函数负责提取表格单元格的文本内容，处理了单元格内的数学公式（`<math>` 标签被转换为 `$...$`）和换行（`<br>` 标签）。

### 11.3.4 分页处理：convert_div

```python
def convert_div(self, el, text, parent_tags):
    is_page = el.has_attr("class") and el["class"][0] == "page"
    if self.paginate_output and is_page:
        page_id = el["data-page-id"]
        pagination_item = "\n\n" + "{" + str(page_id) + "}" + self.page_separator + "\n\n"
        return pagination_item + text
    return text
```

当启用分页输出时，每个页面 `<div>` 会被转换为包含页码和分隔符的标记。格式为 `{page_id}` 加上分隔线，便于后续处理按页切分输出。

### 11.3.5 文本转义：escape 和 process_text

```python
def escape(self, text, parent_tags=None):
    text = super().escape(text, parent_tags)
    if self.options["escape_dollars"]:
        text = text.replace("$", r"\$")
    return text
```

在 `markdownify` 基础转义之上，增加了美元符号的转义。这防止文本中的 `$` 被 Markdown 渲染引擎误解为数学公式分隔符。

`process_text` 方法确保 `<pre>`、`<code>`、`<math>` 等特殊标签内的文本不被转义——这些标签的内容有自己的语义规则。

### 11.3.6 链接处理：convert_a

```python
def convert_a(self, el, text, parent_tags):
    text = self.escape(text)
    text = re.sub(r"([\[\]()])", r"\\\1", text)
    return super().convert_a(el, text, parent_tags)
```

链接文本中的方括号和圆括号需要额外转义，因为这些字符在 Markdown 链接语法中有特殊含义。`[text](url)` 中如果 `text` 包含 `]` 或 `url` 包含 `)`，会破坏链接的解析。

### 11.3.7 Span 处理：convert_span

```python
def convert_span(self, el, text, parent_tags):
    if el.get("id"):
        return f'<span id="{el["id"]}">{text}</span>'
    else:
        return text
```

带有 `id` 属性的 `<span>` 标签被保留为原始 HTML（用于文档内部锚点），其他 `<span>` 标签被透明化（只保留文本内容）。

## 11.4 MarkdownOutput 数据结构

```python
class MarkdownOutput(BaseModel):
    markdown: str
    images: dict
    metadata: dict
```

渲染器的返回值是一个 Pydantic 模型，包含三部分：

- `markdown`：完整的 Markdown 文本。
- `images`：图像字典，键为文件名，值为 PIL Image 对象。调用者负责将图像保存到文件系统。
- `metadata`：文档元数据，包括目录（table of contents）、页面统计信息等。

为什么将图像与 Markdown 文本分开返回，而不是直接将图像保存到文件系统？这是为了保持渲染器的纯粹性——渲染器只负责格式转换，不涉及 I/O 操作。这种设计使得渲染器可以在无文件系统的环境中运行（如 Web 服务），也便于单元测试。

## 11.5 文本清理

```python
def cleanup_text(full_text):
    full_text = re.sub(r"\n{3,}", "\n\n", full_text)
    full_text = re.sub(r"(\n\s){3,}", "\n\n", full_text)
    return full_text.strip()
```

最终的文本清理将连续三个以上的空行压缩为两个（一个空行），并去除首尾空白。这个步骤消除了多个 Block 之间可能产生的过多空行，使输出更加紧凑美观。

## 11.6 HTML 组装层的关键机制

`HTMLRenderer.extract_html` 方法（`marker/renderers/html.py`）是 HTML 组装的核心。它使用 BeautifulSoup 解析每个 Block 的 HTML，找到 `<content-ref>` 标签并替换为对应子 Block 的 HTML 内容。这种模板替换机制使得每个 Block 只需关注自己的 HTML 生成逻辑，不需要了解全局的文档结构。

在顶层（`level == 0`），`extract_html` 还会执行两个优化：

1. `merge_consecutive_tags`：合并连续的 `<b>` 或 `<i>` 标签。例如 `<b>Hello</b><b> World</b>` 合并为 `<b>Hello World</b>`，避免 Markdown 输出中出现 `**Hello****World**`。
2. `merge_consecutive_math`：合并连续的 `<math>` 标签，处理因 Span 拆分导致的公式片段化问题。

## 本章小结

`MarkdownRenderer` 通过"先 HTML 后 Markdown"的两阶段渲染策略，在复用成熟的 HTML-to-Markdown 转换库的基础上，通过自定义的 `Markdownify` 类精确控制了段落连续性、数学公式分隔符、表格合并单元格、文本转义等关键细节。`MarkdownOutput` 数据结构将 Markdown 文本、图像和元数据干净地分离，保持了渲染器的纯粹性和可测试性。整个设计展现了对 Markdown 语法边界情况的深入理解，以及在灵活性与正确性之间的精心权衡。
