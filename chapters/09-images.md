# 第 9 章 图片与图表处理

> "A picture is worth a thousand words." —— Fred R. Barnard

PDF 文档中的图片和图表承载着文字难以替代的信息：数据可视化、架构图、实验结果截图、照片插图。在 PDF 到 Markdown 的转换中，图片处理不仅需要从 PDF 中准确提取图像数据，还需要在 Markdown 输出中以合适的方式引用这些图像。Marker 通过 `Figure` 和 `Picture` 两种 Block 类型、渲染器中的图像提取管线、以及灵活的输出模式，构建了一套完整的图片处理框架。

## 9.1 图片与图表的语义区分

Marker 在 schema 层面对视觉元素进行了明确的类型区分，定义在 `marker/schema/blocks/` 下的不同文件中：

- **Figure**（`marker/schema/blocks/figure.py`）：表示包含数据的图表，如折线图、柱状图、饼图、流程图等。这类元素通常带有标题（caption）、坐标轴标签、图例等辅助信息。
- **Picture**（`marker/schema/blocks/picture.py`）：表示普通图片，如照片、截图、装饰性图像等。

为什么要区分这两种类型？从文档理解的角度看，Figure 和 Picture 有不同的语义权重和处理需求：

1. **图表通常需要辅助文字描述**：一个数据图表如果没有标题和说明，读者很难理解其含义。Marker 的 `Figure` 类支持 `description` 字段来存储图表的文字描述。
2. **不同的提取策略**：在某些场景下，用户可能希望只提取图表而忽略装饰性图片，或者对图表进行特殊的后处理（如 OCR 图表中的文字）。
3. **布局检测模型的分类**：上游的 Surya 布局检测模型本身就区分了这两种视觉元素，Marker 保持了这种语义信息。

## 9.2 Figure 和 Picture 的 Schema 设计

### 9.2.1 Figure 类

```python
class Figure(Block):
    block_type: BlockTypes = BlockTypes.Figure
    description: str | None = None
    html: str | None = None
    block_description: str = "A chart or other image that contains data."
```

`Figure` 类继承自 `Block`，定义了三个关键字段：

- `description`：图表的文字描述，可能由 LLM 模型生成。
- `html`：直接的 HTML 内容，用于 LLM 模式下的富文本输出。
- `block_description`：供 LLM 理解该块语义的描述字符串。

`assemble_html` 方法的实现展示了多层回退逻辑：

```python
def assemble_html(self, document, child_blocks, parent_structure, block_config=None):
    if self.html:
        return super().handle_html_output(document, child_blocks, parent_structure, block_config)
    child_ref_blocks = [
        block for block in child_blocks
        if block.id.block_type == BlockTypes.Reference
    ]
    html = super().assemble_html(document, child_ref_blocks, parent_structure, block_config)
    if self.description:
        html += f"<p role='img' data-original-image-id='{self.id}'>Image {self.id} description: {self.description}</p>"
    return html
```

这里的设计体现了三级优先策略：

1. 如果有 LLM 生成的 `html`，使用 `handle_html_output` 方法处理，这可能包含详细的图表分析。
2. 如果没有 `html` 但有 `description`，生成一个带有图像描述的 `<p>` 标签。`role='img'` 属性符合 WAI-ARIA 规范，表示该段落在语义上代表一张图片。
3. 如果两者都没有，仅输出子块（如 Reference）的内容。

### 9.2.2 Picture 类

```python
class Picture(Block):
    block_type: BlockTypes = BlockTypes.Picture
    description: str | None = None
    block_description: str = "An image block that represents a picture."
    html: str | None = None
```

`Picture` 类的结构与 `Figure` 非常相似，`assemble_html` 方法的逻辑也几乎相同。为什么不将两者合并为一个类？这是因为：

1. 保持类型系统的清晰性——`BlockTypes.Figure` 和 `BlockTypes.Picture` 是不同的枚举值，对应布局检测模型的不同输出类别。
2. 未来可能需要为图表和图片添加不同的处理逻辑（例如图表可能需要 OCR 数据标签）。
3. 在 JSON 输出模式中，`block_type` 字段允许下游系统区分处理不同类型的视觉元素。

## 9.3 图像提取管线

图像的实际提取发生在渲染阶段，由 `BaseRenderer`（定义在 `marker/renderers/__init__.py`）及其子类负责。

### 9.3.1 BaseRenderer 中的图像配置

```python
class BaseRenderer:
    image_blocks: Annotated[
        Tuple[BlockTypes, ...], "The block types to consider as images."
    ] = (BlockTypes.Picture, BlockTypes.Figure)
    extract_images: Annotated[bool, "Extract images from the document."] = True
    image_extraction_mode: Annotated[
        Literal["lowres", "highres"],
        "The mode to use for extracting images.",
    ] = "highres"
```

`image_blocks` 定义了哪些 Block 类型被视为图像块——默认包括 `Picture` 和 `Figure`。`extract_images` 开关允许用户禁用图像提取（例如只需要文本内容时），`image_extraction_mode` 控制提取图像的分辨率。

为什么默认使用高分辨率？在大多数使用场景中，图像质量直接影响最终文档的可读性。高分辨率图像虽然文件更大，但能保留图表中的细节文字和数据标签。用户可以在需要压缩输出大小时切换到 `lowres` 模式。

### 9.3.2 图像提取方法

```python
def extract_image(self, document: Document, image_id, to_base64=False):
    image_block = document.get_block(image_id)
    cropped = image_block.get_image(
        document, highres=self.image_extraction_mode == "highres"
    )
    if to_base64:
        image_buffer = io.BytesIO()
        if not cropped.mode == "RGB":
            cropped = cropped.convert("RGB")
        cropped.save(image_buffer, format=settings.OUTPUT_IMAGE_FORMAT)
        cropped = base64.b64encode(image_buffer.getvalue()).decode(settings.OUTPUT_ENCODING)
    return cropped
```

这个方法的流程是：

1. 通过 Block ID 获取图像块。
2. 调用 Block 的 `get_image` 方法获取裁剪后的图像。这个方法（定义在 `marker/schema/blocks/base.py`）会从页面的高分辨率或低分辨率图像中裁剪出该 Block 对应的区域。
3. 如果需要 Base64 编码（用于 JSON 输出），将 PIL Image 对象转换为指定格式的字节流，再编码为 Base64 字符串。

`cropped.convert("RGB")` 处理了一个重要的细节：PDF 中的图像可能是 RGBA（带透明通道）或 CMYK 色彩空间，而 JPEG 等输出格式只支持 RGB。这一步确保了格式兼容性。

### 9.3.3 Block 级别的图像裁剪

在 `marker/schema/blocks/base.py` 的 `Block.get_image` 方法中：

```python
def get_image(self, document, highres=False, expansion=None, remove_blocks=None):
    image = self.highres_image if highres else self.lowres_image
    if image is None:
        page = document.get_page(self.page_id)
        page_image = page.get_image(highres=highres, remove_blocks=remove_blocks)
        bbox = self.polygon.rescale(
            (page.polygon.width, page.polygon.height), page_image.size
        )
        if expansion:
            bbox = bbox.expand(*expansion)
        image = page_image.crop(bbox.bbox)
    return image
```

这个方法实现了一个两级缓存策略：

1. 首先检查 Block 自身是否已经缓存了图像（`self.highres_image` 或 `self.lowres_image`）。
2. 如果没有缓存，则从页面图像中裁剪。裁剪需要将 Block 的逻辑坐标映射到页面图像的像素坐标。

`expansion` 参数允许在裁剪时扩展边界框，这在某些场景下很有用——例如图表的边缘可能有被裁剪掉的标签。`remove_blocks` 参数允许在获取页面图像时移除某些类型的块，例如移除水印。

## 9.4 HTML 渲染中的图像处理

`HTMLRenderer`（`marker/renderers/html.py`）在递归处理文档树时，遇到图像块会进行特殊处理：

```python
if ref_block_id.block_type in self.image_blocks:
    if self.extract_images:
        image = self.extract_image(document, ref_block_id)
        image_name = f"{ref_block_id.to_path()}.{settings.OUTPUT_IMAGE_FORMAT.lower()}"
        images[image_name] = image
        element = BeautifulSoup(
            f"<p>{content}<img src='{image_name}'></p>", "html.parser"
        )
    else:
        element = BeautifulSoup(f"{content}", "html.parser")
```

当 `extract_images` 为 `True` 时，图像被提取并存储在 `images` 字典中，键为基于 Block ID 生成的文件名（如 `_page_0_Figure_3.png`），HTML 中插入 `<img>` 标签引用该文件。

当 `extract_images` 为 `False` 时，只保留图像的文字内容（即 `description` 生成的描述文本）。这种设计让用户可以在纯文本模式下运行 Marker，仍然获得图像的语义信息。

## 9.5 Markdown 渲染中的图像

在 Markdown 渲染阶段，`MarkdownRenderer` 继承自 `HTMLRenderer`，先生成 HTML 再转换为 Markdown。`markdownify` 库会将 `<img src='...'>` 标签转换为 Markdown 图片语法 `![](...)` 。

图像文件作为 `MarkdownOutput.images` 字典的一部分返回给调用者。调用者负责将图像保存到文件系统，并确保 Markdown 文件中的图片路径正确。这种设计将图像的持久化责任与 Marker 的核心转换逻辑解耦，使得 Marker 可以在不涉及文件系统操作的情况下完成转换。

## 9.6 JSON 输出中的图像

`JSONRenderer`（`marker/renderers/json.py`）对图像的处理有所不同。在 `extract_json` 方法中，当遇到叶级 Block 时，调用 `extract_block_html` 方法：

```python
def extract_json(self, document, block_output):
    cls = get_block_class(block_output.id.block_type)
    if cls.__base__ == Block:
        html, images = self.extract_block_html(document, block_output)
        return JSONBlockOutput(
            html=html, ..., images=images, ...
        )
```

`extract_block_html` 方法（定义在 `BaseRenderer` 中）会遍历 HTML 中的 `content-ref` 标签，对图像块调用 `extract_image` 并传入 `to_base64=True`，将图像数据直接内嵌在 JSON 输出中。这意味着 JSON 输出是自包含的——不需要额外的图像文件。

为什么 JSON 模式使用 Base64 编码而非文件引用？JSON 输出通常用于程序化处理，自包含的格式更便于传输和解析。而 Markdown 输出面向人类阅读，使用文件引用更自然。

## 9.7 图像描述的生成

`Figure` 和 `Picture` 类都有 `description` 字段，这些描述通常由 LLM（大语言模型）在处理管线中生成。当启用 LLM 模式时，Marker 会将图像区域的截图发送给多模态 LLM，获取对图像内容的文字描述。

这些描述有两个用途：

1. **可访问性**：在不提取图像的情况下，文字描述提供了图像内容的替代表示，类似于 HTML 中的 `alt` 属性。
2. **搜索与索引**：文字描述使得图像内容可以被全文检索引擎索引，提升文档的可搜索性。

`assemble_html` 方法中 `data-original-image-id` 属性的设计是为了在后处理阶段能够将描述文本与原始图像关联起来。

## 9.8 图像质量与格式控制

Marker 通过 `settings` 模块（`marker/settings.py`）提供了全局的图像输出配置：

- `OUTPUT_IMAGE_FORMAT`：输出图像的格式（如 `PNG`、`JPEG`）。PNG 无损但文件较大，JPEG 有损但文件更小。
- `OUTPUT_ENCODING`：编码方式，默认 `utf-8`。

在 `BaseRenderer.extract_image` 方法中，RGBA 到 RGB 的转换确保了与 JPEG 格式的兼容性（JPEG 不支持透明通道）。对于需要保留透明背景的场景（如 logo 图片），用户应选择 PNG 格式。

## 9.9 边界情况处理

图像处理中需要考虑的边界情况包括：

1. **跨页图像**：某些大型图表可能跨越两页。Marker 目前将每页的图像区域作为独立 Block 处理，不自动合并跨页图像。
2. **嵌入式矢量图形**：PDF 中的矢量图形（如使用 PDF 绘图指令绘制的图表）不是位图，Marker 通过渲染页面图像后裁剪的方式统一处理，将矢量图形栅格化为位图。
3. **装饰性元素**：页面背景、分隔线等装饰性元素可能被布局检测模型误判为图片。Marker 依赖布局模型的置信度和类型判断来过滤这些噪声。
4. **超大图像**：PIL 库的 `Image.MAX_IMAGE_PIXELS` 被设置为 `None`（在 `marker/renderers/html.py` 中），禁用了解压缩炸弹保护，以支持处理超大页面图像。

## 本章小结

Marker 的图片处理框架以 `Figure` 和 `Picture` 两种 Block 类型为基础，通过 `BaseRenderer` 中的图像提取管线实现了从 PDF 页面到独立图像文件（或 Base64 编码）的转换。Schema 层面的 `description` 字段和多级回退的 `assemble_html` 方法支持了从纯图像提取到 LLM 辅助描述的多种使用模式。HTML 和 Markdown 渲染器通过文件引用方式输出图像，而 JSON 渲染器通过 Base64 编码实现自包含输出。整个设计在图像质量、输出大小和处理灵活性之间取得了良好的平衡。
