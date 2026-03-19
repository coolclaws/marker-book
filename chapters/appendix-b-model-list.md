# 附录 B 模型列表速查

Marker 的高精度文档转换能力，建立在多个深度学习模型的协同工作之上。这些模型各司其职，分别负责版面检测、文字识别、阅读顺序判定、表格解析和公式转换等任务。本附录汇总了 Marker 所使用的全部模型信息，为读者提供一份快速查阅的参考手册。

---

## 模型总览

下表列出了 Marker 管线中涉及的所有深度学习模型及其核心信息：

| 模型名称 | 用途 | 来源项目 | 模型仓库 | 近似大小 |
|----------|------|----------|----------|----------|
| Surya OCR Model | 文字识别 | Surya | `vikp/surya_rec` | ~200MB |
| Surya Layout Model | 版面布局检测 | Surya | `vikp/surya_layout` | ~150MB |
| Surya Reading Order Model | 阅读顺序识别 | Surya | `vikp/surya_order` | ~100MB |
| Surya Table Recognition Model | 表格结构识别 | Surya | `vikp/surya_tablerec` | ~100MB |
| Texify Model | 公式 LaTeX 转换 | Texify | `vikp/texify` | ~400MB |
| Surya Detection Model | 文本行检测 | Surya | `vikp/surya_det` | ~100MB |

> **注意：** 模型大小为近似值，可能因版本更新而有所变化。所有模型均托管在 Hugging Face Hub 上，首次使用时会自动下载并缓存到本地。

---

## 模型详细说明

### 1. Surya OCR Model（文字识别模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Surya OCR / Recognition Model |
| **所属项目** | [Surya](https://github.com/VikParuchuri/surya) |
| **模型仓库** | `vikp/surya_rec`（Hugging Face Hub） |
| **核心用途** | 对 PDF 页面中检测到的文本区域进行光学字符识别，将图像中的文字转换为可编辑的文本字符串 |
| **输入格式** | 裁剪后的文本行图像（PIL Image），通常由 Detection Model 提供边界框坐标后裁剪得到 |
| **输出格式** | 识别出的文本字符串，附带置信度分数 |
| **模型架构** | 基于 Transformer 的 Encoder-Decoder 架构，Encoder 负责图像特征提取，Decoder 自回归生成文本 token |
| **多语言支持** | 支持 90 余种语言的文字识别，包括中文、日文、韩文、阿拉伯文等 |
| **近似大小** | ~200MB |
| **关联章节** | 第 5 章 |

Surya OCR 模型是 Marker 文字识别管线的核心。当 pdftext 提取的文本质量不佳（例如扫描版 PDF）时，Marker 会回退到 Surya OCR 进行全量文字识别。该模型在多语言场景下表现优异，是 Marker 支持多语种文档的关键所在。

---

### 2. Surya Layout Model（版面布局检测模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Surya Layout Model |
| **所属项目** | [Surya](https://github.com/VikParuchuri/surya) |
| **模型仓库** | `vikp/surya_layout`（Hugging Face Hub） |
| **核心用途** | 检测 PDF 页面中的各类版面元素，包括标题、正文段落、图片、表格、公式、页眉页脚等 |
| **输入格式** | PDF 页面的完整渲染图像（PIL Image），通常分辨率为 72-300 DPI |
| **输出格式** | 一组带有类别标签的边界框（Bounding Box），每个框标注了对应区域的类型（如 `Title`、`Text`、`Table`、`Figure`、`Formula` 等） |
| **模型架构** | 基于目标检测（Object Detection）的 Transformer 架构 |
| **支持类别** | 标题（Title）、段落文本（Text）、列表（List）、表格（Table）、图片（Figure）、公式（Formula）、页眉（Header）、页脚（Footer）、脚注（Footnote）、页码（Page Number）、标题（Caption）等 |
| **近似大小** | ~150MB |
| **关联章节** | 第 3 章 |

Layout Model 是 Marker 处理流程的第一个关键环节。准确的版面检测结果直接决定了后续所有处理步骤的质量。该模型能够处理单栏、双栏、多栏等多种复杂排版形式。

---

### 3. Surya Reading Order Model（阅读顺序模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Surya Reading Order Model |
| **所属项目** | [Surya](https://github.com/VikParuchuri/surya) |
| **模型仓库** | `vikp/surya_order`（Hugging Face Hub） |
| **核心用途** | 确定页面上各个版面元素的正确阅读顺序，解决多栏排版、浮动元素等导致的顺序混乱问题 |
| **输入格式** | 页面图像以及 Layout Model 输出的版面元素边界框列表 |
| **输出格式** | 排序后的版面元素序列，每个元素附带一个表示阅读顺序的整数索引 |
| **模型架构** | 基于 Transformer 的序列排序模型 |
| **近似大小** | ~100MB |
| **关联章节** | 第 4 章 |

在学术论文、报纸等多栏排版文档中，简单的从上到下、从左到右的排列无法还原正确的阅读顺序。Reading Order Model 通过学习大量文档排版样式，能够智能地推断出符合人类阅读习惯的元素顺序。

---

### 4. Surya Table Recognition Model（表格识别模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Surya Table Recognition Model |
| **所属项目** | [Surya](https://github.com/VikParuchuri/surya) |
| **模型仓库** | `vikp/surya_tablerec`（Hugging Face Hub） |
| **核心用途** | 识别表格的内部结构，包括行、列的划分以及单元格的合并关系 |
| **输入格式** | 裁剪后的表格区域图像（由 Layout Model 定位后裁剪），以及表格区域内的文本行信息 |
| **输出格式** | 表格的行列结构信息，包括每个单元格的边界框、行号、列号、行跨度和列跨度 |
| **模型架构** | 基于 Transformer 的结构化预测模型 |
| **近似大小** | ~100MB |
| **关联章节** | 第 6 章 |

表格是 PDF 文档中最难处理的元素之一。该模型不仅能识别规整的网格表格，还能处理包含合并单元格、无边框线等复杂表格形式。识别结果会被进一步转换为 Markdown 表格或 HTML 表格格式。

---

### 5. Texify Model（公式 LaTeX 转换模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Texify |
| **所属项目** | [Texify](https://github.com/VikParuchuri/texify) |
| **模型仓库** | `vikp/texify`（Hugging Face Hub） |
| **核心用途** | 将 PDF 中的数学公式图像转换为对应的 LaTeX 源代码 |
| **输入格式** | 裁剪后的公式区域图像（PIL Image） |
| **输出格式** | LaTeX 格式的公式字符串，如 `E = mc^2` 或 `\int_{0}^{\infty} e^{-x} dx` |
| **模型架构** | 基于 Vision Transformer 的 Encoder-Decoder 架构，类似于 image captioning 任务的建模方式 |
| **近似大小** | ~400MB |
| **关联章节** | 第 7 章 |

Texify 是 Marker 处理学术文献时的重要模型。它能够准确地将行内公式和行间公式转换为标准的 LaTeX 表示，使得转换后的 Markdown 文档可以通过 MathJax 或 KaTeX 正确渲染数学公式。Texify 是所有模型中体积最大的，因为公式识别任务需要模型具备丰富的数学符号知识。

---

### 6. Surya Detection Model（文本行检测模型）

| 属性 | 说明 |
|------|------|
| **模型名称** | Surya Detection Model |
| **所属项目** | [Surya](https://github.com/VikParuchuri/surya) |
| **模型仓库** | `vikp/surya_det`（Hugging Face Hub） |
| **核心用途** | 检测页面图像中每一行文本的精确位置，为后续 OCR 识别提供文本行级别的裁剪区域 |
| **输入格式** | PDF 页面的完整渲染图像（PIL Image） |
| **输出格式** | 一组文本行边界框（Bounding Box），每个框精确框定一行文字的位置 |
| **模型架构** | 基于分割（Segmentation）的检测模型 |
| **近似大小** | ~100MB |
| **关联章节** | 第 5 章 |

Detection Model 是 OCR 流程的前置步骤。它通过精确定位每一行文字的位置，为 OCR 模型提供干净的输入图像，从而提升文字识别的准确率。该模型对倾斜文本和密集排版也有良好的鲁棒性。

---

## 硬件需求与资源占用

| 运行环境 | 最低显存 | 推荐显存 | 说明 |
|----------|----------|----------|------|
| GPU（CUDA） | 4GB | 8GB+ | 所有模型均支持 CUDA 加速，推荐使用 NVIDIA GPU |
| GPU（MPS） | 8GB | 16GB+ | Apple Silicon 设备可使用 MPS 后端 |
| CPU | - | 16GB+ 内存 | 支持纯 CPU 运行，但速度显著下降 |

> **提示：** Marker 在运行时会按需加载模型，并非所有模型同时驻留显存。通过配置参数可以控制批处理大小，从而在速度和显存占用之间取得平衡。详见第 16 章配置系统详解。

---

## 模型下载与缓存

所有模型首次使用时通过 Hugging Face Hub 自动下载，默认缓存路径为 `~/.cache/huggingface/hub/`。如果你的环境无法访问外网，可以提前手动下载模型文件并放置到对应的缓存目录中。也可以通过设置 `HF_HOME` 环境变量来自定义缓存路径。
