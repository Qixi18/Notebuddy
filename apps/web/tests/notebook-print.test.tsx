import { Editor } from '@tiptap/core'
import { expect, test } from 'vitest'
import { buildExtensions } from '../src/features/notebook-editor/extensions'
import { buildNotebookPrintHtml } from '../src/features/notebook-editor/printNotebook'

test('the print document renders native and legacy formulas, preserves highlights and leaves the source untouched', () => {
  const editor = new Editor({
    extensions: buildExtensions(),
    content: { type: 'doc', content: [
      { type: 'paragraph', content: [
        { type: 'text', text: '收敛结论', marks: [{ type: 'highlight' }] },
        { type: 'inlineMath', attrs: { latex: 'x^2' } },
        { type: 'text', text: ' 和旧行内公式 $y^3$' },
      ] },
      { type: 'blockMath', attrs: { latex: '$$\\frac{1}{3}$$' } },
      { type: 'paragraph', content: [{ type: 'text', text: '$$\\sum_{i=1}^n i$$' }] },
      { type: 'blockMath', attrs: { latex: '\\unsupportedCommand{x}' } },
    ] },
  })
  const original = editor.getJSON()
  const html = buildNotebookPrintHtml(editor.state.doc, '测试 <笔记>', 'http://127.0.0.1:5173/', '<link rel="stylesheet" href="/math.css">')
  const result = new DOMParser().parseFromString(html, 'text/html')
  expect(result.title).toBe('测试 <笔记>')
  expect(result.querySelector('article mark')?.textContent).toBe('收敛结论')
  expect(result.querySelectorAll('article .katex-mathml math')).toHaveLength(4)
  expect(result.querySelectorAll('article .katex-display')).toHaveLength(2)
  expect(result.querySelector('.print-math-source')?.textContent).toBe('\\unsupportedCommand{x}')
  expect(result.querySelector('.nb-legacy-math-source')).toBeNull()
  expect(result.querySelector('link[href="/math.css"]')).toBeTruthy()
  expect(editor.getJSON()).toEqual(original)
  editor.destroy()
})
