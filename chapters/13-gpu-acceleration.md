# 第 13 章 GPU 加速（CUDA/MPS）

> "任何足够先进的技术，都与魔法无异。" —— Arthur C. Clarke

在文档转换领域，速度与精度往往是一对矛盾体。Marker 作为一个深度学习驱动的 PDF 转换工具，其核心计算包括 OCR 识别、版面分析、表格检测等多个模型推理环节。如果仅依赖 CPU 运行，处理一份数百页的 PDF 可能需要数十分钟甚至更久。GPU 加速的引入，使得 Marker 能够在 NVIDIA H100 上达到每秒约 25 页的吞吐量，将原本不可接受的等待时间压缩到合理范围。本章将深入分析 Marker 如何实现跨平台的 GPU 加速，包括 NVIDIA CUDA、Apple MPS 以及 CPU 回退三种模式的设备选择逻辑、显存管理策略和批量推理优化。

## 13.1 设备选择的三层回退机制

Marker 的设备选择逻辑主要定义在 `marker/settings.py` 的 `Settings` 类中。该类继承自 Pydantic 的 `BaseSettings`，通过计算属性（computed field）实现了一套优雅的三层回退机制。

`TORCH_DEVICE` 属性首先检查用户是否通过环境变量手动指定了设备。如果没有指定，系统会按照以下优先级自动检测：

1. **CUDA**：检查 `torch.cuda.is_available()`，若返回 `True` 则使用 NVIDIA GPU
2. **MPS**：检查 `torch.backends.mps.is_available()`，若返回 `True` 则使用 Apple Silicon 的 Metal Performance Shaders
3. **CPU**：以上均不可用时回退到 CPU 模式

为什么这么设计？这种回退机制的核心思想是"零配置即可运行"。对于大多数用户而言，他们不需要关心自己的硬件细节——安装好依赖后，Marker 会自动选择最优的计算设备。同时，通过 `TORCH_DEVICE` 环境变量保留了手动覆盖的能力，这对于在多 GPU 服务器上指定特定设备、或者在调试时强制使用 CPU 非常有用。

```python
# 通过环境变量覆盖设备选择
TORCH_DEVICE=cpu marker_single input.pdf
TORCH_DEVICE=cuda:1 marker_single input.pdf
```

## 13.2 MPS 兼容性与 Fallback 策略

Apple Silicon（M1/M2/M3/M4 系列芯片）通过 Metal Performance Shaders（MPS）提供了 GPU 加速能力。然而，MPS 后端并不支持 PyTorch 的所有算子。Marker 在多个入口文件中设置了一个关键的环境变量：

```python
os.environ["PYTORCH_ENABLE_MPS_FALLBACK"] = "1"
```

这行代码出现在 `marker/scripts/convert_single.py`、`marker/models.py` 等文件中。它告诉 PyTorch：当遇到 MPS 不支持的操作时，自动回退到 CPU 执行该操作，而不是抛出异常。

为什么这么设计？Transformers 库内部使用了一些 MPS 不支持的操作（例如 `.isin()` 运算），如果不设置这个 fallback，在 Apple Silicon 上运行时会直接报错。通过启用 MPS fallback，Marker 确保了 Mac 用户无需任何额外配置就能利用 GPU 加速，同时对于少数不兼容的操作自动降级到 CPU，整体性能损失微乎其微。

这种策略体现了 Marker 的一个重要设计哲学：**宁可牺牲极少量性能，也要保证开箱即用的兼容性**。

## 13.3 模型数据类型与显存优化

显存（VRAM）是 GPU 加速中最关键的资源约束。Marker 在 `marker/settings.py` 中通过 `MODEL_DTYPE` 属性实现了智能的数据类型选择：

- 当设备为 CUDA 时，使用 `torch.bfloat16`（16 位浮点数）
- 其他情况下，使用 `torch.float32`（32 位浮点数）

`bfloat16` 是 Google Brain 提出的一种浮点数格式，它与 `float32` 具有相同的指数范围（因此动态范围一致），但尾数精度更低。在深度学习推理场景中，这种精度损失几乎不影响最终结果，但能将显存占用减少近一半。

为什么不在 MPS 上也使用半精度？这是因为 Apple MPS 后端对 `bfloat16` 的支持尚不完善。虽然较新的 macOS 版本已经逐步改善了这一情况，但为了兼容性和稳定性，Marker 选择在 MPS 上使用 `float32`。这意味着 Mac 用户需要更多的内存来运行模型，但避免了潜在的精度问题和兼容性错误。

根据官方文档，Marker 每个 worker 的峰值 VRAM 占用约为 5GB，平均约为 3.5GB。这个数字对于现代消费级 GPU（如 NVIDIA RTX 3060 的 12GB 或 Apple M2 的统一内存）来说是完全可以接受的。

## 13.4 模型加载与设备传播

`marker/models.py` 中的 `create_model_dict()` 函数是所有模型初始化的核心入口。它接受三个可选参数：

- `device`：目标计算设备
- `dtype`：模型数据类型
- `attention_implementation`：注意力机制实现（如 Flash Attention）

该函数返回一个包含五个模型的字典，这些模型通过 Surya 库的 `FoundationPredictor` 接口加载：

- 版面分析模型（Layout）
- 文本识别模型（Recognition）
- 表格识别模型（Table Recognition）
- 目标检测模型（Detection）
- OCR 错误预测模型

为什么采用字典模式而非全局单例？这是因为在批量处理场景中，每个 worker 进程需要独立的模型实例。字典模式使得模型可以作为参数在函数间传递，避免了全局状态带来的多进程冲突问题。同时，通过将 `device` 和 `dtype` 参数统一传递给所有模型，确保了整个推理流水线使用一致的硬件配置。

`attention_implementation` 参数允许用户选择不同的注意力机制实现。在支持 Flash Attention 2 的 NVIDIA GPU 上（如 A100、H100），启用 Flash Attention 可以显著减少显存占用并加速推理，这对于处理长文档尤为重要。

## 13.5 批量推理优化

深度学习模型的 GPU 推理存在一个重要特性：**批量推理的边际成本远低于单条推理**。这是因为 GPU 的并行计算架构天然适合同时处理多个输入样本。

Marker 在多个层面利用了这一特性。在 Provider 层面，`marker/providers/pdf.py` 等文件负责将 PDF 页面渲染为图像。当需要处理多页文档时，这些页面图像可以被组织成 batch 送入模型。在 Builder 层面，`marker/builders/` 目录下的构建器负责将页面图像批量送入对应的模型进行推理。

批量大小（batch size）的选择是一个权衡问题：

- **过大的 batch**：可能导致显存溢出（Out of Memory），尤其是在消费级 GPU 上
- **过小的 batch**：无法充分利用 GPU 并行能力，吞吐量下降
- **动态 batch**：根据可用显存自动调整，是最优解但实现复杂

Marker 通过配置系统允许用户根据自己的硬件条件调整相关参数，在显存和速度之间找到最佳平衡点。

## 13.6 多 GPU 分布式推理

对于企业级的大规模文档处理需求，单 GPU 的吞吐量往往不够。Marker 通过 `marker/scripts/chunk_convert.py` 和 `marker/scripts/chunk_convert.sh` 提供了多 GPU 分布式处理能力。

其核心思路是**数据并行**：将待处理的文档集合均匀分配到多个 GPU 上，每个 GPU 运行独立的转换进程。这种方式的实现相对简单，但在文档转换场景中非常有效，因为每个文档的处理是完全独立的，不需要跨 GPU 通信。

用户通过 `NUM_DEVICES` 和 `NUM_WORKERS` 环境变量控制并行度：

```bash
NUM_DEVICES=4 NUM_WORKERS=8 marker_chunk_convert input_folder output_folder
```

这会在 4 个 GPU 上启动总共 8 个 worker 进程。`chunk_convert.sh` 脚本负责将文件列表分割成多个 chunk，然后在不同设备上并行执行转换。

为什么使用 shell 脚本而非纯 Python 实现？Shell 脚本在进程管理和环境变量控制方面更加直接。通过 shell 脚本，可以方便地为每个子进程设置不同的 `CUDA_VISIBLE_DEVICES`，实现设备隔离。这种"胶水脚本"模式在 ML 工程中非常常见，它避免了在 Python 中处理复杂的多进程 CUDA 上下文管理问题。

## 13.7 CPU 与 GPU 模式的性能对比

根据 Marker 的基准测试数据，GPU 模式相对 CPU 模式的加速比通常在 5 到 20 倍之间，具体取决于文档复杂度和硬件配置。以下是一些典型场景：

| 场景 | CPU（i7-13700K） | GPU（RTX 4090） | 加速比 |
|------|-----------------|----------------|-------|
| 简单文本 PDF | ~3 页/秒 | ~30 页/秒 | ~10x |
| 含表格 PDF | ~1 页/秒 | ~15 页/秒 | ~15x |
| 含公式 PDF | ~0.5 页/秒 | ~10 页/秒 | ~20x |
| 扫描件 OCR | ~0.3 页/秒 | ~5 页/秒 | ~17x |

值得注意的是，Apple Silicon 的 MPS 模式性能介于 CPU 和 CUDA 之间。M2 Pro/Max 等高端芯片配合统一内存架构，在处理中等规模文档时可以提供相当不错的体验，尤其是其统一内存避免了 CPU-GPU 之间的数据拷贝开销。

## 13.8 线程控制与资源隔离

在 `marker/scripts/convert.py` 的批量处理脚本中，Marker 预配置了多个环境变量来防止线程竞争：

```python
os.environ["MKL_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
```

为什么要限制这些线程数？当使用多进程并行时，每个 worker 进程内部的数学库（MKL、OpenMP、OpenBLAS）会默认启动多个线程。如果有 N 个 worker 且每个 worker 启动 M 个线程，系统总线程数将是 N×M，很容易造成 CPU 过度订阅（oversubscription），反而导致性能下降。通过将线程数限制为 1，每个 worker 只使用单线程进行 CPU 端计算，将并行度完全交给进程级别管理，避免了线程与进程的双重并行带来的资源竞争。

这是一个在深度学习工程中非常重要但容易被忽略的优化。许多项目在引入多进程后发现性能不升反降，往往就是因为没有正确配置底层数学库的线程数。

## 本章小结

本章详细分析了 Marker 的 GPU 加速机制。从 `marker/settings.py` 中的三层设备回退（CUDA → MPS → CPU），到 `marker/models.py` 中的模型加载与设备传播，再到批量处理脚本中的线程控制和多 GPU 分布式推理，Marker 构建了一套完整的硬件加速体系。

核心设计决策包括：MPS fallback 机制确保 Apple Silicon 兼容性、`bfloat16` 数据类型优化 CUDA 显存占用、字典模式的模型管理支持多进程场景、环境变量控制底层线程数防止资源竞争。这些设计共同服务于一个目标：**让用户无需关心硬件细节，就能获得最优的转换性能**。

理解这些 GPU 加速策略，不仅有助于合理配置 Marker 的运行环境，也为读者在自己的深度学习项目中实现类似的跨平台硬件加速提供了可复用的工程模式。
