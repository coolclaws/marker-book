import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Marker 源码解析',
  description: '高精度 PDF 转 Markdown 的工程实现——深度学习驱动的文档结构化转换深度剖析',
  lang: 'zh-CN',

  head: [
    ['link', { rel: 'icon', href: '/logo.png' }],
  ],

  themeConfig: {
    logo: '/logo.png',
    nav: [
      { text: '首页', link: '/' },
      { text: '开始阅读', link: '/chapters/01-overview' },
      { text: 'GitHub', link: 'https://github.com/VikParuchuri/marker' },
    ],

    sidebar: [
      {
        text: '正文',
        items: [
          { text: '第 1 章 项目概览', link: '/chapters/01-overview' },
          { text: '第 2 章 Repo 结构与处理流程', link: '/chapters/02-repo-structure' },
          { text: '第 3 章 PDF 文本提取', link: '/chapters/03-pdf-text-extraction' },
          { text: '第 4 章 版面检测模型', link: '/chapters/04-layout-detection' },
          { text: '第 5 章 阅读顺序识别', link: '/chapters/05-reading-order' },
          { text: '第 6 章 表格识别与重建', link: '/chapters/06-table-recognition' },
          { text: '第 7 章 数学公式检测与 LaTeX 转换', link: '/chapters/07-math-latex' },
          { text: '第 8 章 代码块识别', link: '/chapters/08-code-blocks' },
          { text: '第 9 章 图片与图表处理', link: '/chapters/09-images' },
          { text: '第 10 章 章节与标题结构重建', link: '/chapters/10-heading-structure' },
          { text: '第 11 章 Markdown 生成器', link: '/chapters/11-markdown-generator' },
          { text: '第 12 章 JSON 输出格式', link: '/chapters/12-json-output' },
          { text: '第 13 章 GPU 加速', link: '/chapters/13-gpu-acceleration' },
          { text: '第 14 章 批量处理与并发', link: '/chapters/14-batch-processing' },
          { text: '第 15 章 CLI 接口设计', link: '/chapters/15-cli-design' },
          { text: '第 16 章 Python API', link: '/chapters/16-python-api' },
          { text: '第 17 章 精度评估框架', link: '/chapters/17-accuracy-evaluation' },
          { text: '第 18 章 与 RAG pipeline 的集成', link: '/chapters/18-rag-integration' },
        ],
      },
      {
        text: '附录',
        items: [
          { text: '附录 A 推荐阅读路径', link: '/chapters/appendix-a-reading-path' },
          { text: '附录 B 模型列表速查', link: '/chapters/appendix-b-model-list' },
          { text: '附录 C 名词解释', link: '/chapters/appendix-c-glossary' },
        ],
      },
    ],

    outline: {
      label: '本页目录',
      level: [2, 3],
    },

    docFooter: {
      prev: '上一章',
      next: '下一章',
    },

    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索', buttonAriaLabel: '搜索' },
          modal: {
            noResultsText: '没有找到结果',
            resetButtonTitle: '清除搜索条件',
            footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
          },
        },
      },
    },

    socialLinks: [
      { icon: 'github', link: 'https://github.com/VikParuchuri/marker' },
    ],

    footer: {
      message: '基于 VitePress 构建',
      copyright: '© 2024-2026 Marker 源码解析',
    },
  },
})
