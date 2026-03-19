# 第 14 章 批量处理与并发

> "分而治之是所有复杂系统的首要策略。" —— Donald Knuth

将单个 PDF 转换为 Markdown 只是 Marker 能力的一个起点。在真实的生产环境中，用户往往需要一次性处理成百上千份文档——可能是一个企业的历史档案库、一个学术机构的论文集合、或者一个法律部门的合同存档。单文件串行处理在这种场景下完全不可接受。本章将深入剖析 Marker 如何通过多进程并发、多 GPU 分片、内存管理和容错机制来实现高效的批量文档转换。

## 14.1 批量处理的核心入口

Marker 提供了两个层次的批量处理入口：

1. **`marker`（对应 `marker/scripts/convert.py`）**：基于进程池的批量转换，适合单机多核或单 GPU 场景
2. **`marker_chunk_convert`（对应 `marker/scripts/chunk_convert.py`）**：基于分片的多 GPU 分布式处理，适合多 GPU 服务器

这两个工具在 `pyproject.toml` 中注册为独立的命令行入口点。它们的分工非常明确：`convert.py` 负责在单个设备上最大化并发吞吐，`chunk_convert.py` 则负责跨设备的任务分配。

为什么要分成两个工具而不是一个统一的入口？这是因为单机多进程和多 GPU 分布式是两个不同层次的并发问题。单机多进程可以通过 Python 的 `multiprocessing` 模块优雅地实现，而多 GPU 分布式涉及设备隔离、进程间通信等更复杂的问题。将两者分离使得每个工具的逻辑保持简洁，用户也可以根据自己的硬件条件选择合适的方案。

## 14.2 进程池架构

`marker/scripts/convert.py` 的核心是基于 `torch.multiprocessing` 的进程池实现。选择 `torch.multiprocessing` 而非标准库的 `multiprocessing` 是一个关键决策——前者能正确处理 CUDA 张量的跨进程共享。

### Worker 生命周期管理

批量处理脚本定义了清晰的 worker 生命周期：

- **`worker_init()`**：在每个 worker 进程启动时调用，负责初始化模型字典。这确保每个进程拥有独立的模型实例和 CUDA 上下文
- **`process_single_pdf()`**：处理单个文件的核心函数，接受文件路径和配置参数，返回页数统计
- **`worker_exit()`**：在 worker 退出时清理资源，释放 GPU 显存

为什么在每个 worker 中独立加载模型，而不是在主进程中加载后共享？这涉及 CUDA 的一个重要限制：**CUDA 上下文不能在 fork 后的进程间安全共享**。如果在主进程中初始化了 CUDA 模型，然后 fork 出子进程，会导致不可预期的错误。因此，Marker 使用 `spawn` 启动方式（而非 `fork`），并在每个子进程中独立初始化模型。

```python
# convert.py 中的进程池使用模式
torch.multiprocessing.set_start_method("spawn")
pool = Pool(
    processes=num_workers,
    initializer=worker_init,
)
```

### 负载均衡策略

进程池使用 `Pool.imap_unordered()` 分发任务。`imap_unordered` 与 `map` 的区别在于：

- 结果不保证按输入顺序返回（unordered）
- 采用惰性求值，不会一次性将所有任务提交到队列
- 空闲的 worker 会自动领取下一个任务

为什么选择 `imap_unordered`？在文档转换场景中，不同 PDF 的页数和复杂度差异巨大——一份 5 页的简单文档可能只需 1 秒，而一份 500 页的扫描件可能需要 5 分钟。如果使用 `map` 均匀分配，快速完成的 worker 会闲置等待慢的 worker。`imap_unordered` 的动态分配机制确保了所有 worker 始终处于忙碌状态，最大化整体吞吐量。

## 14.3 Worker 数量的自动计算

`convert.py` 中的 `convert_cli()` 函数会根据硬件条件自动计算最优 worker 数量。核心逻辑如下：

1. 如果有 GPU 可用，根据 GPU 显存计算每张卡能容纳的 worker 数（每个 worker 峰值约 5GB VRAM）
2. 如果只有 CPU，根据 CPU 核心数确定 worker 数
3. 用户可以通过 `--workers` 参数手动覆盖

自动计算的公式大致为：

```
GPU 模式: workers = 可用显存 / 每worker显存需求
CPU 模式: workers = CPU 核心数 / 2  (留出余量给系统)
```

为什么 CPU 模式要除以 2？因为每个 worker 内部的模型推理本身也会使用一定程度的并行（即使我们将 MKL/OMP 线程限制为 1，PyTorch 内部仍有一些并行操作），过多的 worker 会导致内存压力和上下文切换开销。

## 14.4 进程回收与内存泄漏防护

长时间运行的 Python 进程容易出现内存泄漏，尤其是涉及 C 扩展和 GPU 资源的深度学习应用。Marker 通过 `max_tasks_per_worker` 参数实现了进程回收机制。

当一个 worker 处理了指定数量的文件后，进程池会终止该 worker 并启动一个新的 worker。这种"定期重生"策略确保了即使存在少量内存泄漏，累积效果也不会导致系统崩溃。

```python
pool = Pool(
    processes=num_workers,
    initializer=worker_init,
    maxtasksperchild=max_tasks_per_worker,
)
```

为什么使用 `maxtasksperchild` 而不是手动管理内存？Python 的垃圾回收器无法可靠地释放所有 C 扩展分配的内存（如 CUDA 内存和 pypdfium2 的 C++ 对象）。终止进程是确保所有资源被操作系统回收的最可靠方式。这个模式在 ML 工程中被广泛采用，是一种"暴力但有效"的内存管理策略。

## 14.5 文件过滤与断点续传

批量处理中的一个重要需求是**断点续传**——如果处理过程中断（如机器重启、OOM 错误），应该能从中断点继续，而不是从头开始。

`convert_cli()` 提供了 `--skip_existing` 参数来实现这一功能。其工作原理是：在处理每个文件之前，检查输出目录中是否已存在对应的输出文件（通过 `marker/output.py` 中的 `output_exists()` 函数）。如果已存在，则跳过该文件。

```python
# output.py 中的存在性检查
def output_exists(output_dir, fname_base):
    # 检查 .md, .html, .json 等扩展名
    ...
```

此外，`--max_files` 参数允许限制单次批处理的文件数量，这对于测试和渐进式处理非常有用。`--chunk_idx` 和 `--num_chunks` 参数支持将大型文件集分割成多个块，分别在不同机器上处理。

为什么断点续传基于文件存在性检查而非状态数据库？因为文件存在性检查是无状态的，不需要额外的元数据存储和管理。这使得整个系统更加健壮——即使在意外中断后，也不需要修复任何状态文件就能直接恢复处理。

## 14.6 多 GPU 分片策略

`marker/scripts/chunk_convert.py` 和配套的 `chunk_convert.sh` 实现了更高层次的分布式处理。其核心思想是：

1. 将输入文件列表均匀分割为 `NUM_DEVICES` 个分片（chunk）
2. 为每个分片分配一个 GPU 设备
3. 在每个设备上运行独立的 `convert.py` 实例

这是一种典型的数据并行（Data Parallelism）策略。与模型并行不同，数据并行不需要 GPU 之间的通信，因此实现简单且扩展性好。

```bash
# chunk_convert.sh 的核心逻辑伪代码
for device_id in $(seq 0 $((NUM_DEVICES - 1))); do
    CUDA_VISIBLE_DEVICES=$device_id \
    marker in_folder out_folder \
        --chunk_idx $device_id \
        --num_chunks $NUM_DEVICES \
        --workers $WORKERS_PER_DEVICE &
done
wait
```

为什么使用 `CUDA_VISIBLE_DEVICES` 进行设备隔离？这是 CUDA 生态中最标准的设备管理方式。当设置 `CUDA_VISIBLE_DEVICES=2` 时，该进程只能看到物理 GPU 2，并将其映射为逻辑 `cuda:0`。这比在代码中手动管理设备 ID 更加可靠，因为它完全在环境层面隔离了设备，避免了多个进程意外竞争同一 GPU 的问题。

## 14.7 错误处理与容错

在批量处理数百个文件时，个别文件出错（如 PDF 损坏、编码异常、内存不足）是不可避免的。Marker 的容错策略遵循"单个失败不影响整体"的原则。

`process_single_pdf()` 函数使用了 try-except 包装，捕获单个文件处理中的所有异常：

```python
def process_single_pdf(args):
    try:
        # 初始化 converter 并处理文件
        rendered = converter(filepath)
        save_output(rendered, out_folder, fname_base)
        return page_count
    except Exception as e:
        logger.error(f"Error processing {filepath}: {e}")
        return 0
```

为什么捕获宽泛的 `Exception` 而非特定异常类型？在文档处理场景中，潜在的异常类型非常多样——PDF 解析错误、图像处理错误、模型推理错误、编码错误等。逐一捕获这些异常既不现实也不必要。批量处理的核心需求是"尽可能多地完成处理"，因此宽泛捕获是合理的选择。当然，错误信息会被记录到日志中，方便后续排查。

## 14.8 进度追踪与日志

Marker 通过 `marker/logger.py` 模块配置日志系统。在批量处理过程中，日志信息包括：

- 每个文件的处理开始和完成时间
- 每个文件的页数统计
- 累计完成的文件数和页数
- 错误和警告信息

日志级别可以通过 `settings.py` 中的 `LOGLEVEL` 配置（默认为 `INFO`）。在生产环境中，建议设置为 `WARNING` 以减少日志量；在调试时，可以设置为 `DEBUG` 获取更详细的信息。

批量处理脚本通常还会在处理完成后输出汇总统计：

```
Total files processed: 1234
Total pages processed: 45678
Failed files: 3
Total time: 2h 15m 30s
Average speed: 5.6 pages/second
```

## 14.9 配置传播与一致性

在多进程批量处理中，确保所有 worker 使用一致的配置是关键。Marker 通过 `ConfigParser` 类（定义在 `marker/config/parser.py`）将 CLI 参数转换为配置字典，然后通过进程池的参数传递机制分发给每个 worker。

每个 worker 在 `process_single_pdf()` 内部根据配置字典重新构建 `Converter` 实例。这种"配置序列化 → 传递 → 反序列化"的模式确保了配置在多进程环境中的正确传播，避免了共享可变状态的问题。

为什么每次都重新构建 Converter 而不是复用？除了前述的 CUDA 上下文问题外，重新构建还确保了每次处理的状态是干净的。如果复用 Converter 实例，前一个文件处理中积累的内部状态可能影响下一个文件的处理，导致难以调试的错误。

## 14.10 实际部署建议

基于 Marker 的批量处理架构，以下是一些实际部署建议：

**单 GPU 服务器**：使用 `marker` 命令，worker 数量设为 1-2（取决于 GPU 显存）。对于 24GB 显存的 RTX 4090，可以运行 4 个 worker。

**多 GPU 服务器**：使用 `marker_chunk_convert`，每个 GPU 分配 1-2 个 worker。对于 4 卡 A100（80GB）服务器，可以运行约 16 个 worker。

**CPU 服务器**：使用 `marker` 命令，worker 数量设为 CPU 核心数的一半。处理速度会显著低于 GPU，但对于偶尔的批量任务仍然可行。

**云环境**：可以利用 `--chunk_idx` 和 `--num_chunks` 参数，将任务分配到多个 cloud instance 上并行处理，实现弹性扩展。

## 本章小结

本章深入分析了 Marker 的批量处理与并发架构。核心代码集中在 `marker/scripts/convert.py`（进程池批量处理）和 `marker/scripts/chunk_convert.py`（多 GPU 分片处理）两个模块中。

关键设计决策包括：使用 `torch.multiprocessing` 的 `spawn` 模式确保 CUDA 兼容性；`imap_unordered` 实现动态负载均衡；`maxtasksperchild` 防止内存泄漏；基于文件存在性检查的无状态断点续传；`CUDA_VISIBLE_DEVICES` 实现设备隔离；宽泛异常捕获保证批量处理的鲁棒性。

这些设计共同构成了一个在生产环境中可靠运行的批量文档转换系统，能够从单 GPU 工作站扩展到多 GPU 服务器乃至分布式集群。
