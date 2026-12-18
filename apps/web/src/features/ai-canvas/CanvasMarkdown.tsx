/**
 * AI 画布专用的回答正文渲染（不依赖答疑页/assistant 目录）。
 * 只保留画布需要的：GFM 表格、LaTeX 公式、==重点== 高亮。
 */
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'

type MdastNode = { type: string; value?: string; children?: MdastNode[] }

function splitKeyPointSegments(value: string): Array<{ text: string; key: boolean }> {
  const segments: Array<{ text: string; key: boolean }> = []
  const pattern = /(?<![=\\])==(?!=)((?:[^=\n]|=(?!=))+)==(?!=)/g
  let cursor = 0
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    if (match.index > cursor) segments.push({ text: value.slice(cursor, match.index), key: false })
    segments.push({ text: match[1], key: true })
    cursor = match.index + match[0].length
  }
  if (cursor < value.length) segments.push({ text: value.slice(cursor), key: false })
  return segments
}

/** 把 ==重点句== 渲染成 <mark>（画布自己的高亮，不复用答疑页 class） */
export function remarkKeyPoint() {
  return (tree: MdastNode) => {
    const walk = (node: MdastNode) => {
      const children = node.children
      if (!Array.isArray(children)) return
      for (let i = 0; i < children.length; i += 1) {
        const child = children[i]
        // 数学节点（remark-math 产出）不能当普通文本改，否则公式内容被破坏 → KaTeX 报错
        if (child.type === 'inlineMath' || child.type === 'math') continue
        if (child.type === 'text' && child.value && child.value.includes('==')) {
          const segments = splitKeyPointSegments(child.value)
          if (segments.length === 1 && !segments[0].key) continue
          const replacement = segments.map((s) => s.key
            ? {
                type: 'emphasis',
                data: { hName: 'mark', hProperties: { className: ['ac-key-point'] } },
                children: [{ type: 'text', value: s.text }],
              }
            : { type: 'text', value: s.text })
          children.splice(i, 1, ...replacement)
          i += replacement.length - 1
          continue
        }
        walk(child)
      }
    }
    walk(tree)
  }
}

/** LaTeX 原生分隔符 \(...\) / \[...\] → remark-math 认识的 $ / $$ */
function normalizeMathDelimiters(text: string): string {
  return text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n\n$$\n${inner}\n$$\n\n`)
    // 行内 \(...\)：简单公式用行内 $...$ 保持排版紧凑；复杂公式（含分数/求和/上下标/矩阵等）
    // 用显示公式并前后加空行——remark-math 对密集行内公式和列表项内的复杂公式边界解析不稳。
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => {
      const complex = /\\(frac|sum|int|overline|begin|operatorname)|[{}]|\\dots|\\cdots/.test(inner)
      return complex ? `\n\n$$\n${inner}\n$$\n\n` : `$${inner}$`
    })
}

function MarkdownBody({ source }: { source: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkMath, remarkGfm, remarkKeyPoint]}
      rehypePlugins={[[rehypeKatex, { strict: false, trust: false }]]}
      components={{
        a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
      }}
    >
      {source}
    </ReactMarkdown>
  )
}

/**
 * 资料/笔记正文：整篇喂给 remark-math 时，密集公式会让边界解析错位（KaTeX 报
 * "Can't use function '$'" / "\tag works only in display equations" 等）。
 * 解决：按 $$...$$ 切分——显示公式段单独渲染且确保 $$ 独占一行；普通段按空行分块渲染。
 */
function MathAwareBody({ text }: { text: string }) {
  const parts = text.split(/\$\$([\s\S]*?)\$\$/)
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 1) {
          // 显示公式：$$ 独占一行才是 display 模式（\tag / \begin{aligned} / & 才合法）
          return <MarkdownBody key={i} source={`\n\n$$\n${part}\n$$\n\n`} />
        }
        // 普通段落：按空行分块，避免跨块公式边界串位
        return (
          <div key={i}>
            {part.split(/\n\s*\n/).filter((c) => c.trim()).map((chunk, j) => (
              <MarkdownBody key={j} source={chunk} />
            ))}
          </div>
        )
      })}
    </>
  )
}

export function CanvasMarkdown({ content, normalizeMath = false }: { content: string; normalizeMath?: boolean }) {
  if (normalizeMath) {
    // 先把 \(...\)/\[...\] 转成 $/$$，再按页（课件解析文本有 Page 标记）分块
    const normalized = normalizeMathDelimiters(content)
    const pages = normalized.split(/===== Page \d+ =====/)
    return <>{pages.map((page, i) => <MathAwareBody key={i} text={page} />)}</>
  }
  return <MarkdownBody source={content} />
}
