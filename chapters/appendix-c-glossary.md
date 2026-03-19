# 附录 C 名词解释

本附录收录了全书中频繁出现的技术术语，按英文字母顺序排列。每个术语提供简明的中文解释，帮助读者在阅读过程中快速查阅。

---

### Attention（注意力机制）

Transformer 架构的核心组件。通过计算输入序列中各元素之间的相关性权重，使模型能够动态聚焦于最相关的信息。在 Surya 和 Texify 模型中广泛使用，包括 Self-Attention（自注意力）和 Cross-Attention（交叉注意力）两种形式。

### Batch Size（批处理大小）

一次前向推理中同时处理的样本数量。在 Marker 中，增大 Batch Size 可以提升 GPU 利用率和处理速度，但会消耗更多显存。可通过配置参数调节，详见第 16 章。

### Block（块）

Marker 文档模型中的核心数据单元，代表页面上的一个版面元素。每个 Block 具有类型（如标题、段落、表格等）、边界框坐标和包含的内容。Block 是 Layout Detection 的输出结果，也是后续所有处理步骤的操作对象。详见第 11 章。

### Bounding Box（边界框）

用四个坐标值（x1, y1, x2, y2）描述的矩形区域，分别代表左上角和右下角的坐标。在文档处理中，Bounding Box 用于标注文字行、版面元素、表格单元格等的位置。是连接检测模型与识别模型的关键数据结构。

### CLI（命令行接口）

Command Line Interface 的缩写。Marker 提供了 `marker` 命令行工具，支持单文件转换和批量转换等操作。详见第 15 章。

### CUDA

NVIDIA 推出的并行计算平台和编程模型。Marker 利用 CUDA 在 NVIDIA GPU 上加速深度学习模型的推理过程。使用 CUDA 可以将 PDF 转换速度提升数倍至数十倍。需要安装对应版本的 NVIDIA 驱动和 CUDA Toolkit。

### Decoder（解码器）

Encoder-Decoder 架构中负责生成输出序列的部分。在 Surya OCR 模型中，Decoder 根据 Encoder 提取的图像特征，自回归地逐个生成文本 token。在 Texify 中，Decoder 生成 LaTeX 代码序列。

### DPI（每英寸点数）

Dots Per Inch，衡量图像分辨率的单位。Marker 在将 PDF 页面渲染为图像时需要指定 DPI 值。较高的 DPI 能提供更清晰的图像但会增加计算开销。默认通常使用 72-300 DPI。

### Encoder（编码器）

Encoder-Decoder 架构中负责将输入数据转换为中间表示（特征向量）的部分。在 Surya OCR 中，Encoder 是一个 Vision Transformer，将文本行图像编码为固定维度的特征序列。

### Fine-tuning（微调）

在预训练模型的基础上，使用特定领域的数据继续训练，使模型适应特定任务。Surya 和 Texify 模型均经过在大规模文档数据集上的微调。

### GPU（图形处理器）

Graphics Processing Unit，具有大量并行计算核心，特别适合深度学习模型的推理和训练。Marker 支持 NVIDIA GPU（通过 CUDA）和 Apple Silicon GPU（通过 MPS）。

### Hugging Face Hub

一个开源的机器学习模型和数据集托管平台。Marker 使用的所有深度学习模型均托管在 Hugging Face Hub 上，通过 `transformers` 库自动下载和加载。

### Inference（推理）

使用训练好的深度学习模型对新数据进行预测的过程。在 Marker 中，推理包括版面检测、文字识别、表格解析等多个环节。与训练（Training）相对，推理不更新模型参数。

### LaTeX

一种专业的排版系统，广泛用于学术论文中的数学公式排版。Marker 通过 Texify 模型将 PDF 中的公式图像转换为 LaTeX 源代码，如 `$E = mc^2$`。

### Layout Detection（版面检测）

文档智能处理的关键步骤，目的是识别页面中各个区域的类型和位置，如标题、正文、图片、表格等。Marker 使用 Surya Layout Model 完成这一任务。详见第 3 章。

### Markdown

一种轻量级标记语言，使用简洁的纯文本格式表示文档结构。Marker 的主要输出格式即为 Markdown，支持标题、列表、表格、公式、图片等元素。

### MPS（Metal Performance Shaders）

Apple 提供的 GPU 加速框架，允许在 Apple Silicon（M1/M2/M3/M4 系列芯片）上运行深度学习模型。Marker 支持使用 MPS 作为 PyTorch 的计算后端，为 Mac 用户提供 GPU 加速。

### OCR（光学字符识别）

Optical Character Recognition，将图像中的文字转换为可编辑文本的技术。对于扫描版 PDF 或图像型 PDF，Marker 依赖 Surya OCR 模型进行文字识别。详见第 5 章。

### pdftext

一个 Python 库，用于从 PDF 文件中直接提取嵌入的文本信息，无需 OCR。pdftext 的提取速度远快于 OCR，且能保留字体、大小等元信息。Marker 优先使用 pdftext 提取文本，仅在提取质量不佳时回退到 OCR。详见第 2 章。

### Pipeline（管线/流水线）

将多个处理步骤按顺序串联起来的软件架构模式。Marker 的核心处理流程就是一条 Pipeline，PDF 文档依次经过解析、版面检测、阅读排序、文字识别、后处理、渲染等步骤，最终输出 Markdown。详见第 12 章。

### Processor（处理器）

Marker 架构中的可插拔处理单元。每个 Processor 负责一个特定的处理步骤，如合并文本行、清理格式、处理页眉页脚等。Processor 通过 Pipeline 按顺序调用，支持自定义扩展。详见第 13 章。

### Provider（提供者）

Marker 架构中负责提供基础数据或能力的组件。例如 PDF Provider 负责将 PDF 文件解析为页面图像和基础文本，Model Provider 负责加载和管理深度学习模型。Provider 与 Processor 的分离使得系统更加模块化。详见第 13 章。

### PyTorch

Facebook（Meta）开发的开源深度学习框架。Surya 和 Texify 的所有模型均基于 PyTorch 构建。Marker 依赖 PyTorch 进行模型推理，支持 CPU、CUDA 和 MPS 三种计算后端。

### Reading Order（阅读顺序）

文档页面中各个版面元素应被阅读的先后顺序。在单栏文档中阅读顺序通常是从上到下，但在多栏排版、包含浮动图表的复杂页面中，确定正确的阅读顺序需要专门的模型。详见第 4 章。

### Renderer（渲染器）

Marker 架构中负责将处理后的文档模型转换为最终输出格式的组件。默认的 Markdown Renderer 将文档结构渲染为 Markdown 文本。可以实现自定义 Renderer 以支持 HTML、JSON 等其他输出格式。详见第 14 章。

### Span（跨度）

Marker 文档模型中比 Block 更细粒度的数据单元，代表一段具有相同格式属性的连续文本。一个 Block（如段落）可以包含多个 Span，每个 Span 可以有不同的字体、大小、颜色、粗体/斜体等属性。详见第 11 章。

### Surya

由 Vik Paruchuri 开发的开源文档 AI 工具包，提供 OCR、版面检测、阅读顺序识别和表格识别等能力。Surya 是 Marker 最核心的模型依赖，Marker 中的五个模型中有四个来自 Surya 项目。项目地址：https://github.com/VikParuchuri/surya

### Texify

由 Vik Paruchuri 开发的开源数学公式识别工具，能够将公式图像转换为 LaTeX 代码。Marker 利用 Texify 处理 PDF 中的数学公式。项目地址：https://github.com/VikParuchuri/texify

### Token（标记）

在自然语言处理中，Token 是文本被分词器（Tokenizer）切分后的基本单元。可以是一个字、一个词、或一个子词片段。在 Surya OCR 和 Texify 的 Decoder 中，模型逐个 Token 生成输出文本。

### Transformer

Google 于 2017 年提出的深度学习架构（"Attention Is All You Need"），基于自注意力机制，已成为自然语言处理和计算机视觉领域的主流架构。Marker 使用的所有深度学习模型均基于 Transformer 或其变体构建。

### Vision Transformer（ViT）

将 Transformer 架构应用于图像处理的模型。通过将图像切分为固定大小的 patch（图块），将每个 patch 视为一个 token 输入 Transformer 进行处理。Surya 和 Texify 模型的 Encoder 部分采用了 Vision Transformer 架构。
