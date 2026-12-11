import ReactMarkdown from 'react-markdown'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { normalizePreviewMath } from './previewMath'

export function NotePreviewMarkdown({ text, inline = false, trimPartialFormula = false }: { text: string; inline?: boolean; trimPartialFormula?: boolean }) {
  return <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[[rehypeKatex, { strict: false, trust: false }]]}
    skipHtml disallowedElements={['a', 'img']} unwrapDisallowed components={inline ? { p: 'span' } : undefined}>{normalizePreviewMath(text, trimPartialFormula)}</ReactMarkdown>
}
