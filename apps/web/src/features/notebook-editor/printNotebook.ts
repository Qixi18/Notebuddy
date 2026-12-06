import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import katex from 'katex'
import { notebookKatexOptions, printLegacyMathDecorations, unwrapMathLatex } from './legacyMath'

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[character] as string))
}

export function buildNotebookPrintHtml(doc: ProseMirrorNode, title: string, baseUrl: string, styles: string): string {
  const state = EditorState.create({ doc })
  // A detached, read-only view reuses the editor's rendering rules for old text-based formulas.
  const view = new EditorView(null, { state, editable: () => false, decorations: printLegacyMathDecorations })
  let body: string
  try {
    const root = view.dom
    root.querySelectorAll('.nb-legacy-math-source, .ProseMirror-trailingBreak, .ProseMirror-separator').forEach((element) => element.remove())
    for (const formula of root.querySelectorAll<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]')) {
      if (formula.querySelector('.katex')) continue
      const source = formula.dataset.latex ?? ''
      try {
        katex.render(unwrapMathLatex(source), formula, {
          ...notebookKatexOptions, displayMode: formula.dataset.type === 'block-math',
        })
      } catch {
        formula.classList.add('print-math-source')
        formula.textContent = source
      }
    }
    root.querySelectorAll('img').forEach((image) => { image.loading = 'eager' })
    body = root.innerHTML
  } finally {
    view.destroy()
  }
  const name = escapeHtml(title.trim() || '笔记')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <base href="${escapeHtml(baseUrl)}"><title>${name}</title>${styles}
    <style>
      @page { size: A4; margin: 16mm; }
      body { margin: 0; background: #fff; color: #24322a; font: 11pt/1.65 var(--nb-sans, "Microsoft YaHei", sans-serif); }
      article { max-width: 880px; margin: 0 auto; padding: 36px 24px; overflow-wrap: anywhere; }
      h1, h2, h3, h4 { break-after: avoid; }
      .print-title { margin: 0 0 1.15em; border-bottom: 1px solid #dbe4dc; padding-bottom: .5em; font-size: 20pt; }
      article p { margin: .5em 0; }
      article table { width: 100%; table-layout: fixed; border-collapse: collapse; }
      article td, article th { border: 1px solid #dbe4dc; padding: 5px 7px; vertical-align: top; }
      tr, img, [data-type="block-math"] { break-inside: avoid; }
      article img { max-width: 100%; height: auto; }
      blockquote { border-left: 3px solid #b9d0bc; margin: 12px 0; padding-left: 14px; }
      pre, .print-math-source { white-space: pre-wrap; overflow-wrap: anywhere; font-family: monospace; }
      article pre, article :is([data-callout], [data-example]) { padding: 8px 12px; border: 1px solid #dbe4dc; }
      article :is([data-callout], [data-example])::before { content: attr(data-title); font-weight: 700; }
      article [data-type="block-math"] { display: block; margin: .8em 0; text-align: center; }
      article .katex { font-size: 1.02em; }
      article mark { background: #f8e5a2; color: inherit; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
      @media print { article { max-width: none; padding: 0; } }
    </style></head><body><article><h1 class="print-title">${name}</h1>${body}</article></body></html>`
}

export async function printNotebook(win: Window, doc: ProseMirrorNode, title: string, owner: Document) {
  const styles = Array.from(owner.querySelectorAll('link[rel="stylesheet"], style'))
    .map((node) => node.outerHTML).join('')
  win.document.open()
  win.document.write(buildNotebookPrintHtml(doc, title, owner.baseURI, styles))
  win.document.close()

  // Wait for KaTeX's stylesheet, math fonts and notebook images before printing.
  if (win.document.readyState !== 'complete') {
    await new Promise<void>((resolve) => {
      const ready = () => { clearTimeout(timeout); resolve() }
      const timeout = setTimeout(() => { win.removeEventListener('load', ready); resolve() }, 12000)
      win.addEventListener('load', ready, { once: true })
    })
  }
  if (win.closed) return
  win.document.body.getBoundingClientRect()
  await win.document.fonts?.ready
  if (win.closed) return
  win.focus()
  win.print()
}
