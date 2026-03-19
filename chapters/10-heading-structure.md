# 第 10 章 章节与标题结构重建

> "Order and simplification are the first steps toward the mastery of a subject." —— Thomas Mann

一份结构良好的文档，其标题层次（h1 到 h6）犹如骨架，支撑起整个内容体系。在 PDF 中，标题与正文的区别往往仅体现在字号大小和字重上——没有显式的语义标记来标识"这是一级标题"还是"二级标题"。Marker 的 `SectionHeaderProcessor`（位于 `marker/processors/sectionheader.py`）采用了基于 KMeans 聚类的字号分析算法，从视觉特征中自动推断标题的层级结构。这是一个将无监督机器学习应用于文档结构分析的优雅案例。

## 10.1 标题层级重建的挑战

PDF 格式不包含结构化的标题层级信息（除非生成 PDF 时显式添加了书签/大纲，但这并非总是存在）。我们面临的输入是一系列被布局检测模型标记为 `SectionHeader` 的文本块，每个块有自己的行高（行的物理高度）。挑战在于：

1. **字号的绝对值没有标准**：一份文档中的一级标题可能是 24pt，另一份可能是 18pt。不能使用固定的字号阈值。
2. **层级数量不确定**：有的文档只有两级标题，有的可能有四级甚至更多。
3. **字号差异可能很小**：二级标题 16pt 和三级标题 14pt 之间的差异可能不明显，需要统计方法来区分。
4. **噪声干扰**：某些被标记为 `SectionHeader` 的块可能实际上不是标题，或者行高为 0（空内容）。

## 10.2 SectionHeaderProcessor 的整体设计

`SectionHeaderProcessor` 位于 `marker/processors/sectionheader.py`，其核心思想是：**收集文档中所有标题块的行高，使用 KMeans 聚类将它们分组，再根据组的大小关系分配标题层级。**

### 10.2.1 配置参数

```python
class SectionHeaderProcessor(BaseProcessor):
    block_types = (BlockTypes.SectionHeader, )
    level_count: Annotated[int, "The number of levels to use for headings."] = 4
    merge_threshold: Annotated[float, "The minimum gap between headings..."] = 0.25
    default_level: Annotated[int, "The default heading level..."] = 2
    height_tolerance: Annotated[float, "The minimum height of a heading..."] = 0.99
```

四个可配置参数各有深意：

- `level_count = 4`：默认将标题分为 4 个层级（h1 到 h4）。为什么不用 6 个？实践中，大多数文档的有效标题层级不超过 4 层，过多的层级会导致聚类不稳定（数据点不足以支撑更多的簇）。
- `merge_threshold = 0.25`：当两个相邻簇的均值差异小于较大簇均值的 25% 时，将它们合并为同一层级。这处理了字号差异很小的情况。
- `default_level = 2`：当无法确定标题层级时，默认使用 h2。为什么是 2 而不是 1？因为在大多数文档中，h1 通常是文档标题（全文只有一个），而正文中的章节标题更可能从 h2 开始。
- `height_tolerance = 0.99`：行高匹配的容差系数。一个标题的行高只需达到某个层级范围下限的 99% 即可被归入该层级，这为浮点数精度误差提供了缓冲。

### 10.2.2 主处理流程

```python
def __call__(self, document: Document):
    line_heights: Dict[int, float] = {}
    for page in document.pages:
        for block in page.children:
            if block.block_type not in self.block_types:
                continue
            if block.structure is not None:
                line_heights[block.id] = block.line_height(document)
            else:
                line_heights[block.id] = 0
                block.ignore_for_output = True
```

第一个循环收集所有 `SectionHeader` 块的行高。注意两个重要的处理：

1. 对于没有 `structure`（即没有子内容）的标题块，行高设为 0 并标记 `ignore_for_output = True`。这是一个清理步骤——空标题块可能是布局检测的误报，不应出现在最终输出中。
2. `block.line_height(document)` 方法（定义在 `marker/schema/blocks/base.py`）计算的是 Block 的物理高度除以其包含的行数。这比直接使用字号更可靠，因为 PDF 中的字号信息可能不准确或缺失，而行高可以直接从 Block 的边界框计算得出。

```python
flat_line_heights = list(line_heights.values())
heading_ranges = self.bucket_headings(flat_line_heights)

for page in document.pages:
    for block in page.children:
        if block.block_type not in self.block_types:
            continue
        block_height = line_heights.get(block.id, 0)
        if block_height > 0:
            for idx, (min_height, max_height) in enumerate(heading_ranges):
                if block_height >= min_height * self.height_tolerance:
                    block.heading_level = idx + 1
                    break
        if block.heading_level is None:
            block.heading_level = self.default_level
```

第二个循环将每个标题块的行高与聚类结果进行匹配。`heading_ranges` 是按行高从大到小排序的列表，因此 `idx + 1` 直接对应标题层级（最大的行高对应 h1）。

匹配逻辑使用 `>=` 而非精确匹配，因为同一层级的标题可能有轻微的行高差异。`height_tolerance = 0.99` 进一步放宽了匹配条件。

## 10.3 KMeans 聚类算法详解

`bucket_headings` 是整个处理器的核心算法，让我们逐行分析。

### 10.3.1 边界检查

```python
def bucket_headings(self, line_heights: List[float], num_levels=4):
    if len(line_heights) <= self.level_count:
        return []
```

如果标题数量不超过层级数，聚类没有意义（KMeans 要求数据点数大于簇数）。返回空列表意味着所有标题将使用默认层级 h2。

### 10.3.2 KMeans 聚类

```python
data = np.asarray(line_heights).reshape(-1, 1)
labels = KMeans(n_clusters=num_levels, random_state=0, n_init="auto").fit_predict(data)
data_labels = np.concatenate([data, labels.reshape(-1, 1)], axis=1)
data_labels = np.sort(data_labels, axis=0)
```

使用 scikit-learn 的 KMeans 将行高数据聚类为 `num_levels`（默认 4）个簇。`random_state=0` 确保结果可复现。`n_init="auto"` 让 scikit-learn 自动选择初始化次数。

为什么选择 KMeans 而非其他聚类算法？KMeans 的优势在于：

1. **计算效率高**：对于通常不超过几百个标题的数据集，KMeans 几乎瞬间完成。
2. **一维数据上表现良好**：行高是一维数据，KMeans 在一维上的行为等价于最优量化，效果稳定。
3. **簇数可控**：与 DBSCAN 等密度聚类不同，KMeans 允许直接指定簇数，与 `level_count` 参数天然对应。

代码中 `warnings.filterwarnings("ignore", category=ConvergenceWarning)` 屏蔽了 KMeans 的收敛警告。这是因为当数据中的实际层级数少于 `num_levels` 时，KMeans 可能无法收敛到 `num_levels` 个有意义的簇，但这并不影响后续的合并逻辑。

### 10.3.3 簇合并算法

```python
cluster_means = {int(label): float(np.mean(data_labels[data_labels[:, 1] == label, 0]))
                 for label in np.unique(labels)}
heading_ranges = []
prev_cluster = None
for row in data_labels:
    value, label = row
    if prev_cluster is not None and label != prev_cluster:
        prev_cluster_mean = cluster_means[prev_cluster]
        cluster_mean = cluster_means[label]
        if cluster_mean * self.merge_threshold < prev_cluster_mean:
            heading_ranges.append((label_min, label_max))
            label_min = None
            label_max = None
    # 更新当前范围的最小值和最大值
    prev_cluster = label
```

这段代码的关键在于 `merge_threshold` 的应用。当两个相邻簇的均值比值大于阈值时，它们被视为不同的标题层级；否则合并为同一层级。

举个例子：假设 KMeans 将行高聚类为 4 个簇，均值分别为 30、28、20、14。按 `merge_threshold = 0.25`：

- 30 和 28：`28 * 0.25 = 7 < 30`，两个簇之间差距不足以区分，但这里实际比较的是 `cluster_mean * merge_threshold < prev_cluster_mean`，即 `28 * 0.25 = 7 < 30`，条件成立，所以会分为不同层级。
- 28 和 20：`20 * 0.25 = 5 < 28`，条件成立，分为不同层级。

最终 `heading_ranges` 按行高从大到小排序，大行高对应低层级编号（h1），小行高对应高层级编号（h4）。

## 10.4 SectionHeader 的 Schema 定义

`marker/schema/blocks/sectionheader.py` 定义了标题块的数据结构：

```python
class SectionHeader(Block):
    block_type: BlockTypes = BlockTypes.SectionHeader
    heading_level: Optional[int] = None
    html: str | None = None

    def assemble_html(self, document, child_blocks, parent_structure, block_config=None):
        if self.ignore_for_output:
            return ""
        if self.html:
            return super().handle_html_output(document, child_blocks, parent_structure, block_config)
        template = super().assemble_html(document, child_blocks, parent_structure, block_config)
        template = template.replace("\n", " ")
        tag = f"h{self.heading_level}" if self.heading_level else "h2"
        return f"<{tag}>{template}</{tag}>"
```

几个设计要点：

1. `heading_level` 初始为 `None`，由 `SectionHeaderProcessor` 在处理后填充。
2. `template.replace("\n", " ")`：标题文本中的换行被替换为空格，因为 HTML 标题标签内通常不包含换行。
3. 如果 `heading_level` 为 `None`（处理器未能分配层级），回退到 `h2`。
4. `ignore_for_output` 检查确保空标题不产生输出。

## 10.5 章节层级在文档树中的传播

`Block` 基类中的 `assign_section_hierarchy` 方法（`marker/schema/blocks/base.py`）负责在文档树的渲染过程中维护当前的章节层级上下文：

```python
def assign_section_hierarchy(self, section_hierarchy):
    if self.block_type == BlockTypes.SectionHeader and self.heading_level:
        levels = list(section_hierarchy.keys())
        for level in levels:
            if level >= self.heading_level:
                del section_hierarchy[level]
        section_hierarchy[self.heading_level] = self.id
    return section_hierarchy
```

这个方法的逻辑是：当遇到一个标题块时，清除所有层级大于等于当前标题层级的已记录标题，然后记录当前标题。例如，遇到 h2 时，会清除之前记录的 h2、h3、h4 等，保留 h1。

这个机制确保了每个 Block 在渲染时都能知道自己所属的章节层级上下文。这些信息在 `BlockOutput.section_hierarchy` 中传递，最终出现在 JSON 输出的 `section_hierarchy` 字段中。

## 10.6 Markdown 中的标题渲染

在 Markdown 渲染阶段，`SectionHeader` 生成的 `<h1>` 到 `<h6>` 标签由 `markdownify` 库转换为 ATX 格式的标题：

```markdown
# 一级标题
## 二级标题
### 三级标题
#### 四级标题
```

`MarkdownRenderer` 在初始化 `Markdownify` 时指定 `heading_style="ATX"`，确保使用 `#` 号格式而非 Setext 格式（`=====` 下划线格式）。ATX 格式支持所有 6 个层级，而 Setext 格式只支持两个层级。

## 10.7 目录生成

标题层级信息还被用于生成文档目录（Table of Contents）。`BaseRenderer.generate_document_metadata` 方法中包含了 `document.table_of_contents` 字段，这个字段记录了文档中所有标题的层级和文本内容，形成一个类似书籍目录的结构化数据。

这个目录信息在 Markdown 输出的 `metadata` 字段和 JSON 输出的 `metadata` 字段中都可以获取。下游应用可以利用这些信息生成导航栏、侧边栏目录等交互式元素。

## 10.8 设计的权衡与局限

KMeans 聚类方法虽然在大多数情况下表现良好，但也有一些已知的局限：

1. **短文档问题**：标题数量少于 `level_count` 时，聚类无法执行。此时所有标题使用默认层级 h2，可能丢失层级信息。
2. **单一层级文档**：如果文档中所有标题的字号相同（例如只有一级标题），KMeans 会强制分出多个簇，但 `merge_threshold` 机制会将它们合并回同一层级。
3. **字体样式而非字号区分标题**：某些文档使用粗体/斜体而非字号变化来区分标题层级，此时行高可能相同，聚类无法有效区分。
4. **固定 cluster 数量**：`level_count` 是预设的，不能自适应文档的实际层级数量。虽然 `merge_threshold` 提供了一定的灵活性，但本质上仍受 `level_count` 上限约束。

## 本章小结

`SectionHeaderProcessor` 通过行高聚类的方法，从 PDF 的视觉信息中恢复出文档的标题层级结构。KMeans 算法将标题按字号自动分组，`merge_threshold` 机制处理字号差异过小的情况，`default_level` 提供了无法分类时的安全回退。`SectionHeader` 的 schema 设计和 `section_hierarchy` 传播机制确保了层级信息贯穿整个渲染管线。虽然基于字号的方法存在局限性，但在大多数真实文档上，这种无监督聚类策略提供了令人满意的标题层级重建效果，且无需任何标注数据或预训练。
