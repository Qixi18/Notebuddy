import type { Editor } from '@tiptap/react'

export type SlashContext = {
  pickImage: () => void
  insertMath: (block: boolean) => void
  insertTable: () => void
}

export type SlashCommand = {
  id: string
  label: string
  hint: string
  icon: string
  aliases: string[]
  group: '常用' | '学习内容' | '可视化' | '列表' | '其他'
  run: (editor: Editor, context: SlashContext) => void
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: 'paragraph', label: '正文', hint: '普通文本段落', icon: '¶', aliases: ['text', 'p', '正文'], group: '常用',
    run: (editor) => editor.chain().focus().setParagraph().run(),
  },
  {
    id: 'heading-1', label: '一级标题', hint: '章节标题', icon: 'H1', aliases: ['h1', '标题', 'chapter'], group: '常用',
    run: (editor) => editor.chain().focus().toggleHeading({ level: 1 }).run(),
  },
  {
    id: 'heading-2', label: '二级标题', hint: '小节标题', icon: 'H2', aliases: ['h2', '小标题'], group: '常用',
    run: (editor) => editor.chain().focus().toggleHeading({ level: 2 }).run(),
  },
  {
    id: 'heading-3', label: '三级标题', hint: '更细的层级', icon: 'H3', aliases: ['h3'], group: '常用',
    run: (editor) => editor.chain().focus().toggleHeading({ level: 3 }).run(),
  },
  {
    id: 'table', label: '表格', hint: '插入 3×3 表格', icon: '▦', aliases: ['table', '表格'], group: '常用',
    run: (editor, context) => context.insertTable(),
  },
  {
    id: 'image', label: '图片', hint: '上传笔记附件', icon: '▧', aliases: ['image', 'img', '图片'], group: '常用',
    run: (editor, context) => context.pickImage(),
  },
  {
    id: 'definition', label: '定义', hint: '概念与数学定义块', icon: '◈', aliases: ['def', 'definition', '定义'], group: '学习内容',
    run: (editor) => editor.chain().focus().setCallout({ tone: 'definition', title: '定义' }).run(),
  },
  {
    id: 'theorem', label: '定理', hint: '突出定理与适用条件', icon: '❖', aliases: ['thm', 'theorem', '定理'], group: '学习内容',
    run: (editor) => editor.chain().focus().setCallout({ tone: 'theorem', title: '定理' }).run(),
  },
  {
    id: 'callout', label: '重点提示', hint: '突出关键结论', icon: '✦', aliases: ['tip', 'callout', '重点'], group: '学习内容',
    run: (editor) => editor.chain().focus().setCallout({ tone: 'tip', title: '重点提示' }).run(),
  },
  {
    id: 'pitfall', label: '易错点', hint: '标记易混淆概念与陷阱', icon: '⚠', aliases: ['pitfall', 'warning', '易错', '坑'], group: '学习内容',
    run: (editor) => editor.chain().focus().setCallout({ tone: 'pitfall', title: '易错提醒' }).run(),
  },
  {
    id: 'example', label: '例题', hint: '带标题的例题块', icon: '✎', aliases: ['example', '例题'], group: '学习内容',
    run: (editor) => editor.chain().focus().setExample({ title: '例题' }).run(),
  },
  {
    id: 'toggle-proof', label: '折叠证明', hint: '默认折叠的证明/推导区', icon: '▸', aliases: ['proof', 'toggle', '证明', '推导'], group: '学习内容',
    run: (editor) => editor.chain().focus().setToggle({ title: '查看证明过程', kind: 'proof', defaultOpen: false }).run(),
  },
  {
    id: 'toggle-solution', label: '折叠解答', hint: '默认折叠的例题解答', icon: '▸', aliases: ['solution', 'answer', '解答', '答案'], group: '学习内容',
    run: (editor) => editor.chain().focus().setToggle({ title: '查看详细解答', kind: 'solution', defaultOpen: false }).run(),
  },
  {
    id: 'inline-math', label: '行内公式', hint: '在文字中插入 LaTeX', icon: '∑', aliases: ['math', 'latex', '公式'], group: '学习内容',
    run: (editor, context) => context.insertMath(false),
  },
  {
    id: 'block-math', label: '公式块', hint: '独立的公式段落', icon: '∫', aliases: ['mathblock', '块公式'], group: '学习内容',
    run: (editor, context) => context.insertMath(true),
  },
  {
    id: 'mermaid-flowchart', label: '流程图', hint: 'Mermaid 流程/知识结构图', icon: '◇', aliases: ['mermaid', 'flowchart', '流程图', '图表'], group: '可视化',
    run: (editor) => editor.chain().focus().insertMermaid({
      diagramType: 'flowchart',
      title: '知识流程图',
      source: 'flowchart TD\n    A[核心概念] --> B[分类 A]\n    A --> C[分类 B]',
    }).run(),
  },
  {
    id: 'mermaid-mindmap', label: '思维导图', hint: 'Mermaid 章节知识导图', icon: '❖', aliases: ['mindmap', '思维导图', '导图'], group: '可视化',
    run: (editor) => editor.chain().focus().insertMermaid({
      diagramType: 'mindmap',
      title: '章节思维导图',
      source: 'mindmap\n  root((本章核心))\n    定义与性质\n    典型方法\n    易错总结',
    }).run(),
  },
  {
    id: 'mermaid-state', label: '状态图', hint: 'Mermaid 状态转换图', icon: '◎', aliases: ['state', '状态图'], group: '可视化',
    run: (editor) => editor.chain().focus().insertMermaid({
      diagramType: 'state',
      title: '状态转换图',
      source: 'stateDiagram-v2\n    [*] --> 初始态\n    初始态 --> 运行态: 触发\n    运行态 --> [*]',
    }).run(),
  },
  {
    id: 'mermaid-sequence', label: '时序图', hint: 'Mermaid 协议/交互时序图', icon: '⇅', aliases: ['sequence', '时序图'], group: '可视化',
    run: (editor) => editor.chain().focus().insertMermaid({
      diagramType: 'sequence',
      title: '交互时序图',
      source: 'sequenceDiagram\n    客户端->>服务端: 发起请求\n    服务端-->>客户端: 返回结果',
    }).run(),
  },
  {
    id: 'code', label: '代码块', hint: '等宽代码区域', icon: '</>', aliases: ['code', '代码'], group: '可视化',
    run: (editor) => editor.chain().focus().toggleCodeBlock().run(),
  },
  {
    id: 'bullet', label: '项目符号', hint: '无序列表', icon: '•', aliases: ['list', 'bullet', 'ul'], group: '列表',
    run: (editor) => editor.chain().focus().toggleBulletList().run(),
  },
  {
    id: 'ordered', label: '有序列表', hint: '按顺序编号', icon: '1.', aliases: ['ordered', 'ol'], group: '列表',
    run: (editor) => editor.chain().focus().toggleOrderedList().run(),
  },
  {
    id: 'task', label: '待办', hint: '可勾选的任务', icon: '☑', aliases: ['todo', 'task', 'check'], group: '列表',
    run: (editor) => editor.chain().focus().toggleTaskList().run(),
  },
  {
    id: 'quote', label: '引用', hint: '引用一段资料', icon: '❝', aliases: ['quote', 'blockquote'], group: '其他',
    run: (editor) => editor.chain().focus().toggleBlockquote().run(),
  },
  {
    id: 'divider', label: '分割线', hint: '分隔内容', icon: '—', aliases: ['hr', 'divider'], group: '其他',
    run: (editor) => editor.chain().focus().setHorizontalRule().run(),
  },
]

export function filterSlashCommands(query: string): SlashCommand[] {
  const value = query.trim().toLowerCase()
  if (!value) return SLASH_COMMANDS
  return SLASH_COMMANDS.filter((command) =>
    command.label.toLowerCase().includes(value)
    || command.id.includes(value)
    || command.aliases.some((alias) => alias.toLowerCase().includes(value)),
  )
}
