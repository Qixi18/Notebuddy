import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from '@tiptap/react'

const TONES = [
  { value: 'definition', label: '定义' },
  { value: 'theorem', label: '定理' },
  { value: 'tip', label: '重点' },
  { value: 'note', label: '提示' },
  { value: 'pitfall', label: '易错点' },
  { value: 'warning', label: '注意' },
  { value: 'supplement', label: '补充' },
] as const

const TONE_ICONS: Record<string, string> = {
  definition: '◈',
  theorem: '❖',
  tip: '✦',
  note: '•',
  pitfall: '⚠',
  warning: '!',
  supplement: '○',
}

export function CalloutView({ node, updateAttributes }: NodeViewProps) {
  const isExample = node.type.name === 'example'
  const title = String(node.attrs.title ?? (isExample ? '例题' : '重点提示'))
  const tone = String(node.attrs.tone ?? 'tip')
  const locked = Boolean(node.attrs.locked)
  return <NodeViewWrapper
    className={isExample ? 'nb-example-block' : `nb-callout-block nb-callout-${tone}`}
    data-type={node.type.name}
    data-tone={isExample ? undefined : tone}
    data-locked={locked ? 'true' : undefined}
    data-review={!isExample && tone === 'warning' && title.trim() === '本段待核对' ? 'pending' : undefined}
  >
    <div className="nb-callout-head" contentEditable={false}>
      <span className="nb-callout-icon" aria-hidden="true">{isExample ? '✎' : (TONE_ICONS[tone] ?? '✦')}</span>
      <input
        className="nb-callout-title"
        value={title}
        aria-label={isExample ? '例题标题' : '提示标题'}
        maxLength={80}
        onChange={(event) => updateAttributes({ title: event.target.value })}
      />
      {locked && <span className="nb-block-lock-badge" title="已锁定，禁止 AI 自动改写">已锁定</span>}
      {!isExample && <select
        className="nb-callout-tone"
        aria-label="提示类型"
        value={tone}
        onChange={(event) => updateAttributes({ tone: event.target.value })}
      >
        {TONES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
      </select>}
    </div>
    <NodeViewContent className="nb-callout-content" />
  </NodeViewWrapper>
}
