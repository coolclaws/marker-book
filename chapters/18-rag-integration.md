# 第 18 章 与 RAG Pipeline 的集成

> "知识不是力量，获取知识的能力才是力量。" —— Edward Herring

RAG（Retrieval-Augmented Generation，检索增强生成）已经成为企业级 LLM 应用的核心架构模式。其基本思路是：将私有文档库转化为可检索的向量索引，在用户提问时检索相关文档片段，作为上下文注入 LLM 的提示词中，从而生成有据可查的回答。在这条流水线中，文档的预处理质量直接决定了 RAG 系统的最终效果——垃圾进，垃圾出（Garbage In, Garbage Out）。

Marker 凭借其高精度的 PDF 转换能力和专门的 chunks 输出格式，天然适合作为 RAG pipeline 的文档预处理环节。本章将系统性地探讨 Marker 与 RAG 系统的集成策略，包括文档分块、元数据保留、向量数据库集成、以及与 LangChain 和 LlamaIndex 等主流框架的对接模式。

## 18.1 为什么文档预处理如此关键

在一个典型的 RAG 系统中，从原始 PDF 到最终的 LLM 回答需要经过以下环节：

```
PDF → 文本提取 → 分块 → 向量化 → 索引存储 → 检索 → LLM 生成
```

文档预处理（前三步）的质量会通过"级联效应"影响后续每一步：

- **文本提取错误**：如果表格被错误地提取为散乱的文本行，即使后续的向量化和检索完美无瑕，用户也无法获得正确的表格信息
- **分块不当**：如果一个完整的段落被截断在两个 chunk 中，两个片段都可能失去语义完整性，导致检索时错失相关内容
- **元数据丢失**：如果没有保留标题层次和页码信息，LLM 在生成回答时无法引用具体来源

Marker 在这三个环节都提供了深度支持。

## 18.2 Chunks 输出格式

Marker 提供的四种输出格式中，`chunks` 格式是专门为 RAG 场景设计的。通过 `--output_format chunks` 或配置 `{"output_format": "chunks"}` 启用。

与 JSON 格式的树形结构不同，chunks 格式将文档展平为单层块列表。每个 chunk 是一个独立的、自包含的内容单元，包含：

- **完整的 HTML 内容**：不需要遍历文档树来拼装内容
- **块类型标注**：如 Text、Table、Figure、Equation 等
- **位置信息**：页码和边界框坐标
- **层级信息**：原始文档中的标题层级（section_hierarchy）

```python
from marker.converters.pdf import PdfConverter
from marker.models import create_model_dict

converter = PdfConverter(
    artifact_dict=create_model_dict(),
    config={"output_format": "chunks"},
)
rendered = converter("document.pdf")

for chunk in rendered.children:
    print(f"Type: {chunk.block_type}")
    print(f"Content: {chunk.html}")
    print(f"Page: {chunk.page}")
```

为什么要设计专门的 chunks 格式而不是让用户自行解析 JSON？因为从树形 JSON 构建扁平化的 chunk 列表涉及复杂的树遍历和内容聚合逻辑。不同的 block 类型需要不同的处理策略（例如，表格应该作为一个整体 chunk，而不是按行拆分）。将这些逻辑内置到 `ChunkRenderer`（定义在 `marker/renderers/chunk.py`）中，用户可以直接获得 RAG 就绪的输出。

## 18.3 分块策略的设计考量

分块（Chunking）是 RAG 预处理中最具争议的环节。主流的分块策略包括：

### 固定长度分块

最简单的方法——按固定字符数或 token 数切割文本。优点是实现简单、chunk 大小均匀；缺点是完全无视语义边界，可能把一个句子切成两半。

### 语义分块

基于文档结构（标题、段落、列表）进行分块。Marker 的 chunks 格式天然支持这种策略，因为每个 chunk 对应一个完整的文档块（block）。

### 递归分块

LangChain 的 `RecursiveCharacterTextSplitter` 采用的策略：优先按段落分割，段落过长时按句子分割，句子过长时按字符分割。

**Marker 的推荐策略**是结合语义分块和长度控制：

1. 以 Marker 输出的 block 为基本单元
2. 将过短的相邻 block 合并（如连续的短段落）
3. 将过长的 block 按句子边界分割（如超长的正文段落）
4. 保持表格、公式等特殊 block 的完整性

```python
def smart_chunk(blocks, max_tokens=512, min_tokens=100):
    chunks = []
    buffer = []
    buffer_tokens = 0

    for block in blocks:
        block_tokens = count_tokens(block.html)

        # 特殊块（表格、公式）始终作为独立 chunk
        if block.block_type in ("Table", "Equation", "Figure"):
            if buffer:
                chunks.append(merge_blocks(buffer))
                buffer, buffer_tokens = [], 0
            chunks.append(block)
            continue

        # 累积短块
        if buffer_tokens + block_tokens <= max_tokens:
            buffer.append(block)
            buffer_tokens += block_tokens
        else:
            if buffer:
                chunks.append(merge_blocks(buffer))
            buffer, buffer_tokens = [block], block_tokens

    if buffer:
        chunks.append(merge_blocks(buffer))

    return chunks
```

为什么表格和公式要作为独立 chunk？因为这些元素具有很强的内部结构依赖性。表格的一行脱离其他行就失去了意义，公式的一部分脱离整体也无法理解。将它们作为独立的、不可分割的 chunk 保证了语义完整性。

## 18.4 元数据保留与检索增强

在 RAG 系统中，chunk 的元数据（metadata）与内容同样重要。元数据用于：

- **结果过滤**：如"只检索第 3 章的内容"
- **来源标注**：在 LLM 回答中引用"第 X 页第 Y 节"
- **优先级排序**：标题级别高的 chunk 可能比正文更重要

Marker 的输出自然包含丰富的元数据：

```python
# 从 Marker 输出构建带元数据的 chunk
def build_rag_chunks(rendered):
    rag_chunks = []
    for chunk in rendered.children:
        rag_chunks.append({
            "content": chunk.html,
            "metadata": {
                "source_file": rendered.metadata.get("filename"),
                "page_number": chunk.page,
                "block_type": chunk.block_type,
                "section_hierarchy": chunk.section_hierarchy,
                "bbox": chunk.polygon,  # 边界框坐标
            }
        })
    return rag_chunks
```

`section_hierarchy` 字段特别有价值——它记录了每个 chunk 所属的标题链路（如 `{"1": "第一章", "2": "1.1 概述"}`），使得检索时可以理解 chunk 在文档中的位置上下文。

## 18.5 与 LangChain 的集成

LangChain 是目前最流行的 LLM 应用框架之一。将 Marker 集成到 LangChain 的 RAG pipeline 中，推荐以下模式：

### 自定义 Document Loader

```python
from langchain.schema import Document
from marker.converters.pdf import PdfConverter
from marker.models import create_model_dict

class MarkerPDFLoader:
    def __init__(self, file_path: str, **kwargs):
        self.file_path = file_path
        self.converter = PdfConverter(
            artifact_dict=create_model_dict(),
            config={"output_format": "chunks", **kwargs},
        )

    def load(self) -> list[Document]:
        rendered = self.converter(self.file_path)
        documents = []
        for chunk in rendered.children:
            documents.append(Document(
                page_content=chunk.html,
                metadata={
                    "source": self.file_path,
                    "page": chunk.page,
                    "block_type": chunk.block_type,
                    "section": chunk.section_hierarchy,
                },
            ))
        return documents

# 使用
loader = MarkerPDFLoader("report.pdf")
docs = loader.load()

# 接入 LangChain RAG pipeline
from langchain.vectorstores import Chroma
from langchain.embeddings import OpenAIEmbeddings

vectorstore = Chroma.from_documents(docs, OpenAIEmbeddings())
retriever = vectorstore.as_retriever(search_kwargs={"k": 5})
```

为什么要实现自定义 Loader 而不是用 LangChain 内置的 PDF Loader？LangChain 内置的 `PyPDFLoader` 使用简单的 PDF 文本提取，不具备 OCR、版面分析和表格识别能力。对于包含复杂格式的文档，Marker 的提取质量远高于简单的文本提取。

### 分块与向量化

建议使用 LangChain 的 `RecursiveCharacterTextSplitter` 对 Marker 输出的大块进行进一步切分，但保持小块的完整性：

```python
from langchain.text_splitter import RecursiveCharacterTextSplitter

splitter = RecursiveCharacterTextSplitter(
    chunk_size=1000,
    chunk_overlap=200,
    separators=["\n\n", "\n", " ", ""],
)

# 只对过长的 chunk 进行二次切分
final_docs = []
for doc in docs:
    if len(doc.page_content) > 1000:
        final_docs.extend(splitter.split_documents([doc]))
    else:
        final_docs.append(doc)
```

## 18.6 与 LlamaIndex 的集成

LlamaIndex（原 GPT Index）是另一个主流的 RAG 框架，它提供了更灵活的索引和检索策略。

```python
from llama_index.core import Document as LlamaDocument
from llama_index.core import VectorStoreIndex

# 从 Marker 输出构建 LlamaIndex 文档
documents = []
for chunk in rendered.children:
    documents.append(LlamaDocument(
        text=chunk.html,
        metadata={
            "page": chunk.page,
            "block_type": chunk.block_type,
            "section": str(chunk.section_hierarchy),
        },
    ))

# 构建索引
index = VectorStoreIndex.from_documents(documents)
query_engine = index.as_query_engine()
response = query_engine.query("这份报告的主要结论是什么？")
```

LlamaIndex 的优势在于其丰富的索引类型（如 TreeIndex 可以利用文档的层级结构），这与 Marker 输出中保留的 `section_hierarchy` 信息天然契合。

## 18.7 向量数据库选择

不同的向量数据库适合不同的部署场景：

| 向量数据库 | 适用场景 | 特点 |
|-----------|---------|------|
| Chroma | 本地开发、小规模 | 轻量、嵌入式 |
| Pinecone | 云端生产 | 全托管、自动扩展 |
| Weaviate | 混合搜索 | 支持关键词 + 向量 |
| Milvus | 大规模部署 | 高性能、分布式 |
| pgvector | 已有 PostgreSQL | 无需额外基础设施 |

Marker 输出的元数据（尤其是 `block_type` 和 `section_hierarchy`）可以作为向量数据库的过滤条件（filter），在向量检索之前缩小候选范围：

```python
# 使用 Chroma 的元数据过滤
results = vectorstore.similarity_search(
    "营收增长",
    k=5,
    filter={"block_type": "Table"},  # 只检索表格
)
```

## 18.8 混合搜索策略

纯向量检索有时会遗漏包含精确关键词的 chunk（例如产品型号、法规编号）。混合搜索（Hybrid Search）结合了关键词匹配和语义相似度，是生产环境中的推荐策略。

Marker 输出的结构化元数据为混合搜索提供了额外维度：

```python
# 混合检索伪代码
def hybrid_search(query, vectorstore, keyword_index):
    # 1. 向量检索（语义）
    vector_results = vectorstore.similarity_search(query, k=20)

    # 2. 关键词检索（精确）
    keyword_results = keyword_index.search(query, k=20)

    # 3. 结构化过滤（元数据）
    filtered = [r for r in vector_results + keyword_results
                if r.metadata.get("block_type") != "PageHeader"]

    # 4. 融合排序（Reciprocal Rank Fusion）
    return reciprocal_rank_fusion(vector_results, keyword_results)
```

## 18.9 表格数据的特殊处理

表格在 RAG 系统中需要特殊处理。Marker 输出的表格是 HTML 格式的结构化数据，直接作为 chunk 文本进行向量化可能效果不佳——因为 HTML 标签会稀释语义信号。

推荐的处理策略：

```python
def process_table_for_rag(table_html):
    # 1. 解析 HTML 表格
    rows = parse_html_table(table_html)

    # 2. 生成自然语言描述（用于向量化）
    description = f"这是一个包含 {len(rows)} 行的表格。"
    description += f"列标题为：{', '.join(rows[0])}。"

    # 3. 同时保留原始 HTML（用于展示）
    return {
        "embedding_text": description,
        "display_html": table_html,
        "structured_data": rows,
    }
```

为什么要为表格生成自然语言描述？因为 embedding 模型对结构化数据（如 HTML、CSV）的理解能力有限。将表格的关键信息转化为自然语言，可以显著提升检索准确率。同时保留原始 HTML 用于最终展示，确保用户看到的是完整的表格。

## 18.10 生产环境最佳实践

基于实际部署经验，以下是将 Marker 集成到 RAG pipeline 的最佳实践：

**预处理阶段**：
1. 使用 `marker` 批量命令预处理整个文档库
2. 启用 `--output_format chunks` 直接获得 RAG 就绪的输出
3. 对于高价值文档（如合同、财报），启用 `--use_llm` 提升表格和公式的准确率
4. 保存 Marker 的完整输出（包括 JSON 元数据和图像），便于后续重新索引

**分块策略**：
1. 以 Marker 的 block 为基本单元，保持语义完整性
2. 合并过短的相邻文本块（< 100 tokens）
3. 对过长的块（> 1000 tokens）按句子边界二次切分
4. 表格、公式、图像描述作为独立 chunk，不与文本混合

**索引策略**：
1. 使用 chunk 的 `section_hierarchy` 构建层级索引
2. 为不同的 `block_type` 使用不同的 embedding 策略
3. 保留页码和边界框信息，支持精确的来源引用
4. 定期重新索引，以利用 Marker 新版本的质量改进

**检索策略**：
1. 混合搜索（向量 + 关键词）提高召回率
2. 元数据过滤缩小候选范围
3. 重排序（Reranking）提升精准度
4. 包含上下文窗口（前后各一个 chunk）提供完整语境

## 18.11 端到端示例

以下是一个将 Marker 集成到完整 RAG pipeline 的端到端示例：

```python
from marker.converters.pdf import PdfConverter
from marker.models import create_model_dict
from langchain.vectorstores import Chroma
from langchain.embeddings import OpenAIEmbeddings
from langchain.chat_models import ChatOpenAI
from langchain.chains import RetrievalQA

# 1. 文档预处理
models = create_model_dict()
converter = PdfConverter(
    artifact_dict=models,
    config={"output_format": "chunks"},
)

# 2. 批量转换并构建文档
all_docs = []
for pdf_file in Path("documents/").glob("*.pdf"):
    rendered = converter(str(pdf_file))
    for chunk in rendered.children:
        all_docs.append(Document(
            page_content=chunk.html,
            metadata={
                "source": pdf_file.name,
                "page": chunk.page,
                "type": chunk.block_type,
            },
        ))

# 3. 构建向量索引
vectorstore = Chroma.from_documents(all_docs, OpenAIEmbeddings())

# 4. 构建 QA 链
qa_chain = RetrievalQA.from_chain_type(
    llm=ChatOpenAI(model="gpt-4"),
    retriever=vectorstore.as_retriever(search_kwargs={"k": 5}),
)

# 5. 提问
answer = qa_chain.run("这份报告中的年度营收是多少？")
```

## 本章小结

本章系统性地探讨了 Marker 与 RAG pipeline 的集成。Marker 的 `chunks` 输出格式（由 `marker/renderers/chunk.py` 渲染）为 RAG 场景提供了开箱即用的支持，每个 chunk 包含完整的 HTML 内容、块类型、页码和标题层级等元数据。

核心集成策略包括：语义分块（以 Marker block 为基本单元）、元数据保留（section_hierarchy 支持层级索引和来源引用）、表格特殊处理（自然语言描述 + 原始 HTML 双通道）、混合检索（向量 + 关键词 + 元数据过滤）。与 LangChain 和 LlamaIndex 的集成通过自定义 Document Loader 实现，将 Marker 的高精度转换能力无缝接入主流 RAG 框架。

在 RAG 系统中，文档预处理的质量是整个 pipeline 的基石。选择 Marker 作为预处理工具，等于在最源头保证了数据质量——这是构建高效 RAG 系统最重要的一步。
