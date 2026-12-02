import { Extension, type NodeViewRenderer } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import katex from 'katex'

export const notebookKatexOptions = { throwOnError: true, strict: false, trust: false } as const

const MAX_LATEX = 2000
const WRAPPERS = [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']] as const
const DISPLAY_MATH = /^[ \t]*(?:\$\$((?:\\[\s\S]|[^\\$])+?)\$\$|\\\[((?:\\[\s\S]|[^\\])+?)\\\])[ \t]*(?=$)/gm
const INLINE_MATH = /(?<!\\)\\\(((?:\\.|[^\\\n])+?)\\\)|(?<![\\$])\$((?!\s)(?:\\.|[^\\$\n])+?)\$(?![$\d])/g
const SOURCE_CLASS = 'nb-legacy-math-source'

export function unwrapMathLatex(source: string): string {
  const latex = source.trim()
  const wrapper = WRAPPERS.find(([open, close]) => latex.length >= open.length + close.length
    && latex.startsWith(open) && latex.endsWith(close))
  return wrapper ? latex.slice(wrapper[0].length, -wrapper[1].length).trim() : latex
}

export function renderWrappedMath(render: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const original = props.node.attrs.latex
    if (typeof original !== 'string') return render(props)
    const inner = unwrapMathLatex(original)
    if (inner && inner !== original.trim()) {
      try {
        const displayMode = props.node.type.name === 'blockMath'
        katex.renderToString(inner, { ...notebookKatexOptions, displayMode })
        const node = props.node.type.create({ ...props.node.attrs, latex: inner })
        return render({ ...props, node })
      } catch {
        // Keep the full source available when KaTeX rejects the unwrapped expression.
      }
    }
    return render(props)
  }
}

type Formula = {
  from: number
  to: number
  html: string
  latex: string
  display: boolean
  sourceNodes: number[]
}

type LegacyMathState = { formulas: Formula[]; decorations: DecorationSet }

function collectFormulas(doc: ProseMirrorNode, previous: Formula[] = []): Formula[] {
  const formulas: Formula[] = []
  const rendered = new Map(previous.map(({ latex, display, html }) => [`${display}:${latex}`, html]))

  function add(latex: string, from: number, to: number, display: boolean, sourceNodes: number[]) {
    if (!latex || latex.length > MAX_LATEX) return
    try {
      const key = `${display}:${latex}`
      const html = rendered.get(key) ?? katex.renderToString(latex, { ...notebookKatexOptions, displayMode: display })
      rendered.set(key, html)
      formulas.push({ from, to, html, latex, display, sourceNodes })
    } catch {
      // Leave unsupported or incomplete source available for editing.
    }
  }

  doc.descendants((node, pos) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return !node.isTextblock
    const start = pos + 1
    const first = node.firstChild
    const last = node.lastChild
    // The former Markdown parser treated the inner dollars of $$...$$ as inline math.
    if (node.type.name === 'paragraph' && node.childCount === 3 &&
        first?.isText && last?.isText && !first.marks.length && !last.marks.length &&
        first.text?.trim() === '$' && last.text?.trim() === '$' && node.child(1).type.name === 'inlineMath') {
      add(String(node.child(1).attrs.latex).trim(), start, start + node.content.size, true, [start + first.nodeSize])
      return false
    }

    let text = ''
    let offset = 0
    let hardBreaks: number[] = []
    function flush(end: number) {
      const displayRanges: Array<{ from: number; to: number }> = []
      if (node.type.name === 'paragraph') {
        for (const match of text.matchAll(DISPLAY_MATH)) {
          const from = start + offset + match.index
          const to = from + match[0].length
          const latex = (match[1] ?? match[2]).trim()
          if ((match.index === 0 && offset > 0) || (to === start + end && end < node.content.size)) continue
          displayRanges.push({ from, to })
          add(latex, from, to, true, hardBreaks.filter((position) => position >= from && position < to))
        }
      }
      for (const match of text.matchAll(INLINE_MATH)) {
        const from = start + offset + match.index
        const to = from + match[0].length
        if (displayRanges.some((range) => range.from < to && from < range.to)) continue
        const latex = (match[1] ?? match[2]).trim()
        if (match[2] && /\p{Script=Han}/u.test(latex.replace(/\\text\s*\{[^{}]*\}/g, ''))) continue
        add(latex, from, to, false, [])
      }
      text = ''
      hardBreaks = []
    }
    node.forEach((child, childOffset) => {
      if (child.isText && !child.marks.some((mark) => ['code', 'link'].includes(mark.type.name))) {
        if (!text) offset = childOffset
        text += child.text
      } else if (child.type.name === 'hardBreak') {
        if (!text) offset = childOffset
        hardBreaks.push(start + childOffset)
        text += '\n'
      } else {
        flush(childOffset)
      }
    })
    flush(node.content.size)
    return false
  })
  return formulas
}

function isEditingFormula(state: EditorState, formula: Formula): boolean {
  const { from, to, empty } = state.selection
  return empty
    ? from > formula.from && from < formula.to
    : from >= formula.from && to <= formula.to
}

function decorateFormulas(state: EditorState, formulas: Formula[], showSourceWhileEditing = true): DecorationSet {
  const decorations = formulas.flatMap((formula) => {
    const { from, to, html, latex, display, sourceNodes } = formula
    if (showSourceWhileEditing && isEditingFormula(state, formula)) return []
    const widget = Decoration.widget(from, (view, getPos) => {
      const element = view.dom.ownerDocument.createElement('span')
      element.dataset.type = display ? 'block-math' : 'inline-math'
      element.dataset.latex = latex
      element.innerHTML = html
      if (view.editable) element.title = '双击选择 LaTeX 原文'
      element.addEventListener('dblclick', (event) => {
        const start = getPos()
        if (!view.editable || start === undefined) return
        event.preventDefault()
        event.stopPropagation()
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, start, start + to - from)))
        view.focus()
      })
      return element
    }, { key: `${display}:${latex}:${to - from}` })
    return [
      widget,
      Decoration.inline(from, to, { class: SOURCE_CLASS }),
      ...sourceNodes.map((pos) => Decoration.node(pos, pos + 1, { class: SOURCE_CLASS })),
    ]
  })
  return DecorationSet.create(state.doc, decorations)
}

export function printLegacyMathDecorations(state: EditorState): DecorationSet {
  return decorateFormulas(state, collectFormulas(state.doc), false)
}

export const LegacyMathDisplay = Extension.create({
  name: 'legacyMathDisplay',
  addProseMirrorPlugins() {
    const plugin: Plugin<LegacyMathState> = new Plugin({
      state: {
        init: (_, state) => {
          const formulas = collectFormulas(state.doc)
          return { formulas, decorations: decorateFormulas(state, formulas) }
        },
        apply: (transaction, value, oldState, state) => {
          if (!transaction.docChanged && (!transaction.selectionSet || !value.formulas.some(
            (formula) => isEditingFormula(oldState, formula) !== isEditingFormula(state, formula),
          ))) return value
          const formulas = transaction.docChanged ? collectFormulas(state.doc, value.formulas) : value.formulas
          return { formulas, decorations: decorateFormulas(state, formulas) }
        },
      },
      props: {
        decorations: (state) => plugin.getState(state)?.decorations,
      },
    })
    return [plugin]
  },
})
