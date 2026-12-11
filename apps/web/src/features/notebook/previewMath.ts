import katex from 'katex'
import type { DocNode } from '../../types'

// Copy example code intact. Normalize the older LaTeX delimiters in prose for remark-math.
const PREVIEW_WRAPPERS = /(?<code>^[ \t]*(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\k<fence>[ \t]*(?=\n|$)|(?<tick>`+)[^\n]*?\k<tick>)|(?<!\\)\\\[(?<display>[\s\S]*?)\\\]|(?<!\\)\\\((?<inline>[^\n]*?)\\\)|(?<![\\$])\$\$(?!\$)(?<dollarBlock>(?:\\[\s\S]|[^\\$])+?)\$\$(?!\$)|(?<![\\$])\$(?!\$)(?:\\[^\n]|[^\\$\n])+?\$(?!\$)|(?<![\\$])(?<open>\$\$(?!\$)|\$(?!\$)|\\\[|\\\()/gm
const MATH_SPANS = /(?<!\\)\$\$([\s\S]+?)\$\$|(?<![\\$])\$([^$\n]+?)\$(?!\$)/g
const MATH_DELIMITERS = [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']] as const

export function normalizePreviewMath(text: string, trimPartialFormula = false) {
  let preview = text.replace(/\r\n?/g, '\n')
  if (trimPartialFormula) {
    const last = [...preview.matchAll(PREVIEW_WRAPPERS)].at(-1)
    if (last?.groups?.open) {
      const tail = preview.slice(last.index + last[0].length)
      // A lone dollar may be a currency marker. Trim only delimited fragments that look like math.
      if (last[0] !== '$' || /^[a-z]\b|[\\^_=+{}]/i.test(tail)) preview = `${preview.slice(0, last.index).trimEnd()}…`
    }
  }
  return preview.replace(PREVIEW_WRAPPERS, (match, ...args) => {
    const groups = args.at(-1) as Record<string, string | undefined>
    const block = groups.display ?? groups.dollarBlock
    if (block?.trim()) return `\n\n$$\n${block.trim()}\n$$\n\n`
    return groups.inline?.trim() ? `$${groups.inline.trim()}$` : match
  })
}

/** Read up to two real formulas from the selected heading's own section or an exact body block. */
export function sectionFormulaPreview(content: DocNode, blockId: string): string[] {
  const nodes = content.content ?? []
  const index = nodes.findIndex(node => node.attrs?.blockId === blockId)
  if (index < 0) return []
  const section = nodes[index]
  const level = Number(section.attrs?.level ?? 1)
  const end = section.type === 'heading'
    ? nodes.findIndex((node, i) => i > index && node.type === 'heading' && Number(node.attrs?.level ?? 1) <= level)
    : index + 1
  const display = new Set<string>(), inline = new Set<string>()

  function add(source: string, standalone: boolean) {
    let latex = source.trim()
    const wrapper = MATH_DELIMITERS.find(([open, close]) => latex.startsWith(open) && latex.endsWith(close) && latex.length > open.length + close.length)
    if (wrapper) latex = latex.slice(wrapper[0].length, -wrapper[1].length).trim()
    if (!latex || latex.length > 2000) return
    const target = standalone ? display : inline
    if (target.size >= 2 || target.has(latex)) return
    try {
      katex.renderToString(latex, { displayMode: true, strict: false, trust: false })
      target.add(latex)
    } catch { /* The source text stays available in the notebook. */ }
  }

  function visit(node: DocNode) {
    if (display.size >= 2 || node.type === 'codeBlock') return
    if (node.type === 'blockMath' || node.type === 'inlineMath') {
      add(String(node.attrs?.latex ?? ''), node.type === 'blockMath')
      return
    }
    if (node.type === 'text' && node.text && !node.marks?.some(mark => mark.type === 'code')) {
      for (const match of normalizePreviewMath(node.text).matchAll(MATH_SPANS)) add(match[1] ?? match[2], !!match[1])
    }
    node.content?.forEach(visit)
  }
  nodes.slice(index, end < 0 ? undefined : end).forEach(visit)
  return [...new Set([...display, ...inline])].slice(0, 2)
}
