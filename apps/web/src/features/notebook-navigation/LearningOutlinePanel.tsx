import katex from 'katex'
import { notebookKatexOptions, unwrapMathLatex } from '../notebook-editor/legacyMath'
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { JSONContent } from '@tiptap/core'

export type IndexTab = 'sections' | 'formulas' | 'examples' | 'highlights'

export interface LearningIndexItem {
  id: string
  label: string
  subtitle?: string
  level: number
  kind: IndexTab
  parentId?: string
  preview?: JSONContent[]
}

function plainText(node: JSONContent | undefined): string {
  if (!node) return ''
  if (node.type === 'text') return String(node.text ?? '')
  if (node.type === 'inlineMath' || node.type === 'blockMath') {
    return String(node.attrs?.latex ?? '')
  }
  return (node.content ?? []).map(plainText).join('')
}

export function extractLearningIndex(doc: JSONContent | undefined): Record<IndexTab, LearningIndexItem[]> {
  const sections: LearningIndexItem[] = []
  const formulas: LearningIndexItem[] = []
  const examples: LearningIndexItem[] = []
  const highlights: LearningIndexItem[] = []

  const nodes = doc?.content ?? []
  let currentH1Id: string | undefined
  let currentSectionTitle = ''
  let nearestHeading = ''

  for (const node of nodes) {
    const blockId = typeof node.attrs?.blockId === 'string' ? node.attrs.blockId : ''
    if (!blockId) continue

    if (node.type === 'heading') {
      const level = Number(node.attrs?.level ?? 1)
      const label = plainText(node).trim() || '未命名标题'
      nearestHeading = label
      if (level === 1 || !currentSectionTitle) currentSectionTitle = label
      if (level === 1) {
        currentH1Id = blockId
      }
      sections.push({
        id: blockId,
        label,
        level,
        kind: 'sections',
        parentId: level > 1 ? currentH1Id : undefined,
      })
    } else if (node.type === 'blockMath') {
      const latex = String(node.attrs?.latex ?? '').trim()
      if (latex) {
        formulas.push({
          id: blockId,
          label: latex,
          subtitle: currentSectionTitle || undefined,
          level: 1,
          kind: 'formulas',
        })
      }
    } else if (node.type === 'paragraph' && /^例(?:题|\s*\d+)/.test(plainText(node).trim())) {
      examples.push({id:blockId, label:plainText(node).trim(), preview:node.content, subtitle:nearestHeading, level:1, kind:'examples'})
    } else if (node.type === 'example') {
      const title = String(node.attrs?.title || '例题').trim()
      const first = node.content?.[0]
      const detail = plainText(first).trim()
      const showDetail = !!detail && /^例(?:题|\s*\d+(?:\.\d+)*)?[：:]?$/.test(title)
      examples.push({
        id: blockId,
        label: showDetail ? title + ' ' + detail : title,
        ...(showDetail ? {preview:[{type:'text',text:title + ' '}, ...(first?.content ?? [])]} : {}),
        subtitle: nearestHeading || undefined,
        level: 1,
        kind: 'examples',
      })
    } else if (node.type === 'callout') {
      const tone = String(node.attrs?.tone ?? 'tip')
      const title = String(node.attrs?.title ?? '重点提示').trim()
      const prefixMap: Record<string, string> = {
        definition: '定义',
        theorem: '定理',
        pitfall: '易错',
        warning: '注意',
        tip: '重点',
      }
      highlights.push({
        id: blockId,
        label: plainText(node.content?.[0]).trim() || title,
        preview: node.content?.[0]?.content,
        subtitle: [title || prefixMap[tone] || '提示', nearestHeading].filter(Boolean).join(' · '),
        level: 1,
        kind: 'highlights',
      })
    }
  }

  return { sections, formulas, examples, highlights }
}


const MathPreview = memo(function MathPreview({ source, display = false }: { source:string; display?:boolean }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const row = ref.current
    const box = row?.parentElement
    if (!display || !row || !box || typeof ResizeObserver === 'undefined') return
    const fit = () => {
      row.style.zoom = '1'
      const ratio = box.clientWidth / Math.max(1, row.scrollWidth)
      row.style.zoom = String(Math.max(.76, Math.min(1, ratio)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(box)
    return () => observer.disconnect()
  }, [source, display])
  const latex = unwrapMathLatex(source)
  // Keep the number in normal flow so it never overlaps the expression.
  const tag = display ? /\\tag\{([0-9A-Za-z.:-]+)\}\s*$/.exec(latex) : null
  try {
    const html = katex.renderToString(tag ? latex.slice(0,tag.index) : latex, {
      ...notebookKatexOptions, displayMode:display, maxSize:12, maxExpand:1000,
    })
    return <span ref={ref} className={display ? 'nb-index-equation' : 'nb-index-inline'}>
      <span dangerouslySetInnerHTML={{__html:html}} />
      {tag && <span className="nb-index-tag">({tag[1]})</span>}
    </span>
  } catch {
    return <span className="nb-index-invalid" title={latex}>公式暂无法显示</span>
  }
})

function richText(text:string) {
  return text.split(/(\$\$[^$]+\$\$|\$[^$\n]+\$|\\\(.+?\\\)|\\\[.+?\\\]|\\[a-zA-Z]+[^一-龥，。；：、！？\n$]*)/g)
    .map((part,i) => i%2 ? <MathPreview key={i} source={part}/> : part)
}

function indexLabel(item: LearningIndexItem) {
  if (item.kind === 'formulas') return <MathPreview display source={item.label}/>
  if (!item.preview?.length) return richText(item.label)
  return item.preview.map((part,i) => part.type === 'inlineMath' || part.type === 'blockMath'
    ? <MathPreview key={i} source={plainText(part)}/> : richText(plainText(part)))
}

export function LearningOutlinePanel({
  content,
  activeBlockId,
  onJump,
}: {
  content: JSONContent
  activeBlockId?: string
  onJump: (blockId: string) => void
}) {
  const [tab, setTab] = useState<IndexTab>('sections')
  const [query, setQuery] = useState('')
  const [maxLevel, setMaxLevel] = useState<1 | 2 | 3>(3)
  const [collapsedH1, setCollapsedH1] = useState<Set<string>>(new Set())
  const [previousBlockId, setPreviousBlockId] = useState<string | undefined>()

  const index = useMemo(() => extractLearningIndex(content), [content])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = index[tab]
    return list.filter((item) => {
      if (tab === 'sections') {
        if (!q && item.level > maxLevel) return false
        if (!q && item.level > 1 && item.parentId && collapsedH1.has(item.parentId)) return false
      }
      if (!q) return true
      return item.label.toLowerCase().includes(q) || (item.subtitle?.toLowerCase().includes(q) ?? false)
    })
  }, [collapsedH1, index, maxLevel, query, tab])

  function handleJump(targetId: string) {
    if (activeBlockId && activeBlockId !== targetId) {
      setPreviousBlockId(activeBlockId)
    }
    onJump(targetId)
  }

  function toggleAllCollapsed() {
    const h1Ids = index.sections.filter((s) => s.level === 1).map((s) => s.id)
    if (collapsedH1.size >= h1Ids.length && h1Ids.length > 0) {
      setCollapsedH1(new Set())
    } else {
      setCollapsedH1(new Set(h1Ids))
    }
  }

  return (
    <div className="nb-learning-nav" aria-label="学习导航与索引">
      <div className="nb-learning-nav-search">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索标题、公式、例题…"
          aria-label="搜索目录与学习索引"
        />
      </div>

      <div className="nb-learning-nav-tabs" role="tablist">
        {([
          ['sections', '章节', index.sections.length],
          ['formulas', '公式', index.formulas.length],
          ['examples', '例题', index.examples.length],
          ['highlights', '重点', index.highlights.length],
        ] as const).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            title={label + " · " + count}
            className={`nb-learning-nav-tab${tab === key ? ' is-active' : ''}`}
            onClick={() => setTab(key)}
          >
            <span>{label}</span>
            <small>{count}</small>
          </button>
        ))}
      </div>

      {tab === 'sections' && (
        <div className="nb-learning-nav-controls">
          <span className="nb-learning-nav-levels">
            层级
            {([1, 2, 3] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                className={maxLevel === lvl ? 'is-active' : ''}
                onClick={() => setMaxLevel(lvl)}
              >
                {lvl}
              </button>
            ))}
          </span>
          <button type="button" className="nb-learning-nav-collapse-all" onClick={toggleAllCollapsed}>
            {collapsedH1.size > 0 ? '展开全部' : '折叠全部'}
          </button>
        </div>
      )}

      {previousBlockId && (
        <button
          type="button"
          className="nb-learning-nav-return"
          onClick={() => {
            const backId = previousBlockId
            setPreviousBlockId(undefined)
            onJump(backId)
          }}
        >
          ← 返回跳转前位置
        </button>
      )}

      <ul className="nb-learning-nav-list">
        {filtered.length === 0 ? (
          <li className="nb-learning-nav-empty">{query.trim() ? '没有匹配项，请调整关键词' : '本篇暂无' + ({ sections:'章节', formulas:'独立公式', examples:'例题', highlights:'重点' })[tab]}</li>
        ) : (
          filtered.map((item) => {
            const isH1 = tab === 'sections' && item.level === 1
            const isCollapsed = isH1 && collapsedH1.has(item.id)
            return (
              <li
                key={`${item.kind}-${item.id}`}
                className={`nb-learning-nav-item is-level-${item.level}${activeBlockId === item.id ? ' is-active' : ''}`}
              >
                {isH1 && (
                  <button
                    type="button"
                    className="nb-learning-nav-caret"
                    aria-label={isCollapsed ? '展开章节' : '折叠章节'}
                    onClick={() => {
                      setCollapsedH1((prev) => {
                        const next = new Set(prev)
                        if (next.has(item.id)) next.delete(item.id)
                        else next.add(item.id)
                        return next
                      })
                    }}
                  >
                    {isCollapsed ? '▸' : '▾'}
                  </button>
                )}
                <button
                  type="button"
                  className="nb-learning-nav-link"
                  onClick={() => handleJump(item.id)}
                  title={item.label}
                >
                  <span className={item.kind === 'formulas' ? 'nb-index-scroll' : 'nb-learning-nav-label'}>{indexLabel(item)}</span>
                  {item.subtitle && <small className="nb-learning-nav-sub">{richText(item.subtitle)}</small>}
                </button>
              </li>
            )
          })
        )}
      </ul>
    </div>
  )
}
