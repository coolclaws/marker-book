# 第 12 章 JSON 输出格式

> "Data is the new oil." —— Clive Humby

Markdown 是面向人类阅读的输出格式，但在许多应用场景中，程序化地访问文档的结构化数据才是核心需求：构建知识图谱、训练机器学习模型、实现语义搜索、自定义渲染管线。Marker 的 `JSONRenderer`（位于 `marker/renderers/json.py`）提供了一种保留完整文档结构信息的 JSON 输出格式，让下游应用可以按需消费文档数据。

## 12.1 为什么需要 JSON 输出

Markdown 输出虽然易读，但存在几个固有限制：

1. **信息损失**：Markdown 转换过程中，Block 的位置信息（坐标、边界框）、类型信息、置信度等元数据会丢失。
2. **结构扁平化**：Markdown 是线性的文本格式，无法直接表达文档的树状结构（页面包含块，块包含行，行包含 Span）。
3. **不可逆转换**：从 Markdown 反推原始文档结构是困难的，甚至是不可能的。

JSON 输出格式解决了这些问题。它保留了文档的层次结构、每个 Block 的位置和类型信息，以及图像的 Base64 编码数据。这使得下游应用可以：

- 精确定位每个文本块在原始 PDF 中的位置
- 按 Block 类型（标题、段落、表格、公式）过滤和提取内容
- 访问章节层级关系（section hierarchy）
- 以自定义的方式重新渲染文档内容

## 12.2 JSONRenderer 的实现

### 12.2.1 类定义

```python
class JSONRenderer(BaseRenderer):
    image_blocks: Annotated[
        Tuple[BlockTypes],
        "The list of block types to consider as images.",
    ] = (BlockTypes.Picture, BlockTypes.Figure)
    page_blocks: Annotated[
        Tuple[BlockTypes],
        "The list of block types to consider as pages.",
    ] = (BlockTypes.Page,)
```

`JSONRenderer` 直接继承自 `BaseRenderer`（而非 `HTMLRenderer`），这是一个有意的设计选择。为什么不像 `MarkdownRenderer` 那样继承 `HTMLRenderer`？因为 JSON 输出不需要完整的 HTML 文档组装——它直接递归遍历 `BlockOutput` 树，提取每个节点的信息。跳过 `HTMLRenderer` 的 HTML 组装层可以避免不必要的 HTML 解析开销。

### 12.2.2 主入口

```python
def __call__(self, document: Document) -> JSONOutput:
    document_output = document.render(self.block_config)
    json_output = []
    for page_output in document_output.children:
        json_output.append(self.extract_json(document, page_output))
    return JSONOutput(
        children=json_output,
        metadata=self.generate_document_metadata(document, document_output),
    )
```

入口方法的流程简洁明了：

1. 调用 `document.render(self.block_config)` 触发文档树的递归渲染，生成 `BlockOutput` 树——这一步与 Markdown 渲染共享。
2. 遍历文档的每个页面，对每页调用 `extract_json` 进行递归 JSON 提取。
3. 将结果包装在 `JSONOutput` 中返回，附带文档元数据。

### 12.2.3 递归 JSON 提取

`extract_json` 是 `JSONRenderer` 的核心方法：

```python
def extract_json(self, document: Document, block_output: BlockOutput):
    cls = get_block_class(block_output.id.block_type)
    if cls.__base__ == Block:
        html, images = self.extract_block_html(document, block_output)
        return JSONBlockOutput(
            html=html,
            polygon=block_output.polygon.polygon,
            bbox=block_output.polygon.bbox,
            id=str(block_output.id),
            block_type=str(block_output.id.block_type),
            images=images,
            section_hierarchy=reformat_section_hierarchy(block_output.section_hierarchy),
        )
    else:
        children = []
        for child in block_output.children:
            child_output = self.extract_json(document, child)
            children.append(child_output)
        return JSONBlockOutput(
            html=block_output.html,
            polygon=block_output.polygon.polygon,
            bbox=block_output.polygon.bbox,
            id=str(block_output.id),
            block_type=str(block_output.id.block_type),
            children=children,
            section_hierarchy=reformat_section_hierarchy(block_output.section_hierarchy),
        )
```

这个方法使用了一个关键的分支逻辑：通过 `cls.__base__ == Block` 判断当前块是叶节点还是容器节点。

**叶节点**（直接继承自 `Block` 的类，如 `Text`、`Equation`、`Code` 等）：调用 `self.extract_block_html` 解析 HTML 中的 `content-ref` 标签，处理图像提取。返回的 `JSONBlockOutput` 包含完整的 HTML 内容和可能的图像数据。

**容器节点**（继承自 `Block` 的中间类，如 `PageGroup`、`ListGroup` 等）：递归处理子节点，构建树状结构。容器节点的 `html` 字段直接使用 `block_output.html`，因为它的内容由子节点的 HTML 组合而成。

为什么使用 `cls.__base__ == Block` 而非显式列举叶节点类型？这种设计更具扩展性——当添加新的 Block 类型时，只要它直接继承 `Block`，就会自动被当作叶节点处理，无需修改 `JSONRenderer` 的代码。

## 12.3 JSON 输出的数据模型

### 12.3.1 JSONBlockOutput

```python
class JSONBlockOutput(BaseModel):
    id: str
    block_type: str
    html: str
    polygon: List[List[float]]
    bbox: List[float]
    children: List["JSONBlockOutput"] | None = None
    section_hierarchy: Dict[int, str] | None = None
    images: dict | None = None
```

每个 Block 在 JSON 中的表示包含以下字段：

- `id`：Block 的唯一标识符，格式为 `/page/{page_id}/{block_type}/{block_id}`。这种路径式 ID 既唯一又可读，便于调试和引用。
- `block_type`：Block 的类型字符串，如 `"Text"`、`"Equation"`、`"SectionHeader"` 等。
- `html`：Block 的 HTML 内容。注意，即使是 JSON 输出，每个 Block 的内容仍然以 HTML 格式表示——这是因为 Block 的渲染管线统一生成 HTML，JSON 渲染器只是改变了文档结构的表示方式，而非内容的格式。
- `polygon`：Block 在页面上的多边形坐标（通常是四个角点），格式为 `[[x1,y1], [x2,y2], [x3,y3], [x4,y4]]`。
- `bbox`：Block 的边界框（bounding box），格式为 `[x_min, y_min, x_max, y_max]`。
- `children`：子 Block 列表（仅容器节点有此字段），形成递归的树状结构。
- `section_hierarchy`：章节层级字典，记录当前 Block 所属的各级标题。键为层级编号（1 表示 h1），值为对应标题 Block 的 ID。
- `images`：图像数据字典，键为 Block ID，值为 Base64 编码的图像数据。

### 12.3.2 JSONOutput

```python
class JSONOutput(BaseModel):
    children: List[JSONBlockOutput]
    block_type: str = str(BlockTypes.Document)
    metadata: dict
```

顶层 `JSONOutput` 表示整个文档：

- `children`：页面级的 `JSONBlockOutput` 列表。
- `block_type`：固定为 `"Document"`。
- `metadata`：文档元数据，包括目录和页面统计信息。

## 12.4 section_hierarchy 的处理

```python
def reformat_section_hierarchy(section_hierarchy):
    new_section_hierarchy = {}
    for key, value in section_hierarchy.items():
        new_section_hierarchy[key] = str(value)
    return new_section_hierarchy
```

`section_hierarchy` 在内部表示中使用 `BlockId` 对象作为值，但 JSON 序列化要求所有值都是基本类型。`reformat_section_hierarchy` 将 `BlockId` 转换为字符串格式。

这个设计意味着 JSON 输出中的每个 Block 都知道自己属于哪些章节。例如，一个段落可能有：

```json
{
  "section_hierarchy": {
    "1": "/page/0/SectionHeader/2",
    "2": "/page/0/SectionHeader/5",
    "3": "/page/1/SectionHeader/1"
  }
}
```

这表示该段落位于由三级标题定义的章节中。下游应用可以利用这些信息进行章节级的内容提取和导航。

## 12.5 图像在 JSON 中的处理

JSON 输出中的图像通过 `BaseRenderer.extract_block_html` 方法处理：

```python
if ref_block_id.block_type in self.image_blocks and self.extract_images:
    images[ref_block_id] = self.extract_image(document, ref_block_id, to_base64=True)
```

当处理到图像类型的 Block 时，调用 `extract_image` 并传入 `to_base64=True`，将图像编码为 Base64 字符串。这些图像数据被存储在 `JSONBlockOutput` 的 `images` 字段中。

为什么使用 Base64 而非外部文件引用？JSON 输出的设计目标是自包含——一个 JSON 文件就包含了文档的所有信息，无需额外的资源文件。这在 API 调用、消息传递等场景中尤为方便。当然，Base64 编码会使数据大小增加约 33%，对于图片密集的文档可能导致较大的 JSON 文件。

如果用户不需要图像数据，可以设置 `extract_images=False` 来跳过图像提取，此时 `images` 字段为空或仅包含图像的文字描述。

## 12.6 JSON 输出与 Markdown 输出的对比

| 特性 | Markdown 输出 | JSON 输出 |
|------|--------------|-----------|
| 可读性 | 高（面向人类） | 低（面向程序） |
| 结构信息 | 隐含在格式中 | 显式的树状结构 |
| 位置信息 | 无 | 完整的坐标和边界框 |
| 类型信息 | 无 | 每个 Block 有明确类型 |
| 章节层级 | 通过标题标记隐含 | 每个 Block 的 section_hierarchy |
| 图像存储 | 外部文件引用 | Base64 内嵌 |
| 自包含性 | 否（依赖图像文件） | 是 |
| 文件大小 | 较小 | 较大（Base64 图像） |
| 适用场景 | 阅读、发布 | 程序处理、数据提取 |

## 12.7 JSON 输出的典型使用场景

### 12.7.1 结构化数据提取

通过遍历 JSON 树，可以精确提取特定类型的内容。例如，提取所有数学公式：

```python
def extract_equations(json_output):
    equations = []
    for page in json_output["children"]:
        for block in page.get("children", []):
            if block["block_type"] == "Equation":
                equations.append({
                    "html": block["html"],
                    "bbox": block["bbox"],
                    "page": page["id"]
                })
    return equations
```

### 12.7.2 自定义渲染

JSON 输出可以作为自定义渲染管线的输入。例如，将文档转换为 React 组件：

```python
def block_to_react(block):
    if block["block_type"] == "SectionHeader":
        level = block["section_hierarchy"]
        return f"<Heading level={{{len(level)}}}>{block['html']}</Heading>"
    elif block["block_type"] == "Code":
        return f"<CodeBlock>{block['html']}</CodeBlock>"
    # ... 处理其他类型
```

### 12.7.3 语义搜索索引

JSON 输出中的位置信息和章节层级使得构建细粒度的搜索索引成为可能。每个文本块可以独立索引，并关联其在文档中的精确位置和章节上下文。

### 12.7.4 文档比对

两份 PDF 的 JSON 输出可以进行结构化比对，不仅比较文本内容的差异，还能比较布局结构的变化。这在文档版本管理和审计场景中尤为有用。

## 12.8 与 BaseRenderer 的关系

`JSONRenderer` 直接继承 `BaseRenderer`，复用了以下基础设施：

1. `extract_image` 方法：图像提取和 Base64 编码。
2. `extract_block_html` 方法：处理叶节点的 HTML 和图像。
3. `generate_document_metadata` 方法：生成文档元数据。
4. `generate_page_stats` 方法：生成每页的统计信息。

但 `JSONRenderer` 不使用 `HTMLRenderer` 的 `extract_html` 方法——这是两种渲染器的本质区别。`extract_html` 将整个文档组装为一个 HTML 字符串，而 `extract_json` 保持了文档的树状结构。

## 12.9 metadata 的结构

`generate_document_metadata` 方法（定义在 `marker/renderers/__init__.py`）生成的元数据包含两个主要部分：

```python
metadata = {
    "table_of_contents": document.table_of_contents,
    "page_stats": self.generate_page_stats(document, document_output),
}
```

`table_of_contents` 是文档目录，由标题块的层级和文本组成，提供了文档的宏观结构概览。

`page_stats` 是每页的统计信息，包含：

- `page_id`：页面编号。
- `text_extraction_method`：文本提取方法（`pdftext`、`surya` 或 `gemini`），指示该页使用了哪种 OCR 方法。
- `block_counts`：每种 Block 类型的数量统计，如 `[("Text", 5), ("SectionHeader", 2), ("Figure", 1)]`。
- `block_metadata`：聚合的 Block 元数据，包括 LLM 请求次数、错误次数、token 使用量等。

这些统计信息对于评估转换质量和调试问题非常有价值。例如，如果某一页的 `text_extraction_method` 是 `surya`（基于 OCR 而非直接提取），说明该页可能是扫描件，转换质量可能较低。

## 12.10 设计的扩展性

`JSONRenderer` 的设计天然支持扩展。添加新的 Block 类型时：

1. 新 Block 类继承 `Block` 并实现 `assemble_html` 方法。
2. `JSONRenderer` 的 `extract_json` 方法通过 `cls.__base__ == Block` 自动将其识别为叶节点。
3. 新 Block 的 HTML 内容、坐标和类型信息会自动出现在 JSON 输出中。

不需要修改 `JSONRenderer` 的任何代码。这种开放-封闭原则的体现，使得 Marker 的 Block 类型系统可以持续演进而不影响渲染器的稳定性。

## 本章小结

`JSONRenderer` 作为 Marker 的结构化输出接口，将文档的完整层次结构、每个 Block 的类型和坐标信息、以及 Base64 编码的图像数据封装在一个自包含的 JSON 文件中。与 Markdown 输出的"为人类而设计"不同，JSON 输出"为程序而设计"，支持结构化数据提取、自定义渲染、语义搜索索引等高级应用场景。递归的 `extract_json` 方法通过 `cls.__base__ == Block` 的类型判断实现了叶节点和容器节点的自动区分，`section_hierarchy` 字段为每个 Block 提供了完整的章节上下文。整个设计在保持简洁的同时，提供了丰富的文档结构信息，是 Marker 面向开发者生态的重要输出接口。
