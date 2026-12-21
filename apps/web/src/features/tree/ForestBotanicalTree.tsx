import { memo, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import type { WatercolorTree } from './WatercolorTree'
import type { CourseCanopy as CanopyGeometry } from './courseCanopyGeometry'
import { CourseCanopy, type LeafPreview } from './CourseCanopy'
import { TreeAction } from './TreeAction'
import { operationSize } from './treeInteraction'
import { HomeNotePreview } from '../home/HomeNotePreview'
import { FOREST_ROOT_CAPTION_Y } from './forestGroveLayout'
import { computeBotanicalCalloutLayout, type BotanicalCalloutLayout } from './botanicalCalloutLayout'

export const ForestBotanicalTree = memo(function ForestBotanicalTree({
  tree,
  canopy,
  callouts: providedCallouts,
  branches,
  zoom,
  growingBooks,
  growingNotes,
  pins,
  search,
  onRoot,
  onNotebook,
  onNote,
  onExpandBooks,
  onFocus,
  onReveal,
  viewKey,
  onToggleHome,
  homeBusy,
}: ComponentProps<typeof WatercolorTree> & {
  canopy: CanopyGeometry
  callouts?: BotanicalCalloutLayout
  viewKey: string
  onToggleHome?: () => void
  homeBusy?: boolean
}) {
  const [preview, setPreview] = useState<LeafPreview>()
  const [hoveredBookId, setHoveredBookId] = useState<string>()
  const [hoveredLeafId, setHoveredLeafId] = useState<string>()
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const dismissedLeaf = useRef<string | undefined>(undefined)
  const keep = () => clearTimeout(hideTimer.current)
  const dismiss = () => {
    keep()
    dismissedLeaf.current = preview?.leaf.section.id
    setPreview(undefined)
  }
  const leave = () => {
    keep()
    dismissedLeaf.current = undefined
    hideTimer.current = setTimeout(() => setPreview(undefined), 180)
  }
  useEffect(() => () => clearTimeout(hideTimer.current), [])
  useEffect(() => {
    setPreview(current => {
      const anchor = current?.target.closest('[data-note-id]')
      return anchor?.contains(document.activeElement) || anchor?.matches(':hover') ? current : undefined
    })
  }, [viewKey])
  useEffect(() => {
    setHoveredBookId(undefined)
    setHoveredLeafId(undefined)
  }, [tree.course.course_id])

  const callouts = useMemo(
    () => providedCallouts ?? computeBotanicalCalloutLayout(canopy),
    [providedCallouts, canopy],
  )

  const { course } = tree
  const previewId = `forest-preview-${course.course_id}`
  const size = operationSize(Math.max(0.75, zoom))
  const captionOffsetY = (tree.captionY ?? tree.y + FOREST_ROOT_CAPTION_Y) - tree.y
  const titleGlyphs = Array.from(course.name)
  const displayName = titleGlyphs.length > 16 ? `${titleGlyphs.slice(0, 15).join('')}…` : course.name
  const badgeWidth = Math.min(340, Math.max(154, displayName.length * 22 + 64))
  const sideActionOffset = badgeWidth / 2 + 24
  const searchTerm = search.trim().toLocaleLowerCase()
  const highlighted = useMemo(() => {
    const matched = canopy.items.flatMap(item =>
      item.leaves
        .filter(leaf => searchTerm && leaf.section.title.toLocaleLowerCase().includes(searchTerm))
        .map(leaf => leaf.section.id),
    )
    return new Set([...pins, ...matched, ...(hoveredLeafId ? [hoveredLeafId] : [])])
  }, [canopy.items, pins, searchTerm, hoveredLeafId])

  const activeBookId = hoveredBookId
  const statusDotClass = `kt-status-dot kt-status-dot-${course.learning_state}`

  return (
    <g
      transform={`translate(${tree.x},${tree.y})`}
      className={`kt-tree kt-forest-botanical kt-tree-${course.learning_state}${activeBookId ? ' has-branch-focus' : ''}`}
      data-course-id={course.course_id}
    >
      <CourseCanopy
        canopy={canopy}
        empty={!branches.length}
        forest
        zoom={Math.max(0.8, zoom)}
        learningState={course.learning_state}
        hoveredBookId={activeBookId}
        hoveredLeafId={hoveredLeafId}
        onHoverBook={setHoveredBookId}
        growingBooks={growingBooks}
        growingNotes={growingNotes}
        highlighted={highlighted}
        interactivePins={pins}
        previewId={previewId}
        previewNoteId={preview?.leaf.section.id}
        onPreview={next => {
          if (dismissedLeaf.current === next.leaf.section.id) return
          dismissedLeaf.current = undefined
          keep()
          setPreview(next)
          if (document.activeElement?.contains(next.target)) onReveal(next.leaf)
        }}
        onLeave={leave}
        onNotebook={onNotebook}
        onNote={onNote}
      />

      {/* Level 3: Radial leaf-proximity knowledge points with short curved Bezier leaders & status dots */}
      {callouts.leafCallouts.length > 0 && (
        <g className="kt-botanical-callouts" aria-label="知识点标注">
          {callouts.leafCallouts.map(callout => {
            const noteId = callout.leaf.section.id
            const dimmed = Boolean(activeBookId && activeBookId !== callout.book.id)
            const bookFocused = Boolean(activeBookId && activeBookId === callout.book.id)
            const isHighlighted = highlighted.has(noteId)
            const hitX = callout.side < 0 ? callout.labelX - 240 : callout.statusDotX - 6
            return (
              <g
                key={noteId}
                className={`kt-leaf-callout${dimmed ? ' is-dimmed' : ''}${bookFocused ? ' is-book-focused' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                data-callout-note-id={noteId}
                data-callout-book-id={callout.book.id}
                onMouseEnter={() => {
                  setHoveredBookId(callout.book.id)
                  setHoveredLeafId(noteId)
                }}
                onMouseLeave={() => {
                  setHoveredBookId(undefined)
                  setHoveredLeafId(undefined)
                }}
              >
                <path className="kt-leaf-leader" d={callout.leaderPath} fill="none" />
                <circle className="kt-leaf-leader-dot" cx={callout.dot.x} cy={callout.dot.y} r="2.1" />
                <TreeAction
                  className="kt-leaf-callout-action"
                  label={`打开知识点：${callout.leaf.section.title}（${callout.book.title}）`}
                  onActivate={() => onNote(callout.book, callout.leaf.section)}
                  onFocus={() => {
                    setHoveredBookId(callout.book.id)
                    setHoveredLeafId(noteId)
                  }}
                >
                  <title>{`${callout.leaf.section.title} · 所属笔记：${callout.book.title}`}</title>
                  <rect x={hitX} y={callout.labelY - 15} width="252" height="30" rx="4" fill="transparent" />
                  <circle className={statusDotClass} cx={callout.statusDotX} cy={callout.labelY} r="2.7" />
                  <text
                    className="kt-leaf-callout-text"
                    x={callout.labelX}
                    y={callout.labelY}
                    textAnchor={callout.textAnchor}
                    dominantBaseline="central"
                  >
                    {callout.displayTitle}
                  </text>
                </TreeAction>
              </g>
            )
          })}
        </g>
      )}

      {/* Level 2: Primary branch base notebook anchors (serif bold + count subtitle + soft paper wash) */}
      {callouts.branchLabels.length > 0 && (
        <g className="kt-botanical-branches" aria-label="笔记主枝干标题">
          {callouts.branchLabels.map(label => {
            const dimmed = Boolean(activeBookId && activeBookId !== label.book.id)
            const focused = Boolean(activeBookId && activeBookId === label.book.id)
            const plateX = label.side < 0 ? label.x - label.width - 8 : label.x - 8
            const underlineX1 = label.side < 0 ? label.x - Math.min(label.width - 6, 96) : label.x
            const underlineX2 = label.side < 0 ? label.x : label.x + Math.min(label.width - 6, 96)
            return (
              <g
                key={label.book.id}
                className={`kt-branch-callout${dimmed ? ' is-dimmed' : ''}${focused ? ' is-focused' : ''}`}
                data-branch-label-book-id={label.book.id}
                onMouseEnter={() => setHoveredBookId(label.book.id)}
                onMouseLeave={() => setHoveredBookId(undefined)}
              >
                <TreeAction
                  className="kt-branch-callout-action"
                  label={`继续阅读笔记：${label.book.title}`}
                  onActivate={() => onNotebook(label.book)}
                  onFocus={() => setHoveredBookId(label.book.id)}
                >
                  <title>{`${label.book.title}（${label.subtitle}）· 点击继续阅读`}</title>
                  <rect
                    className="kt-branch-base-wash"
                    x={plateX}
                    y={label.y - 14}
                    width={label.width + 16}
                    height="40"
                    rx="10"
                  />
                  <line
                    className="kt-branch-underline"
                    x1={underlineX1}
                    y1={label.y + 9}
                    x2={underlineX2}
                    y2={label.y + 9}
                  />
                  <text
                    className="kt-branch-callout-text"
                    x={label.x}
                    y={label.y - 2}
                    textAnchor={label.textAnchor}
                    dominantBaseline="central"
                  >
                    {label.displayTitle}
                  </text>
                  <text
                    className="kt-branch-callout-sub"
                    x={label.x}
                    y={label.y + 18}
                    textAnchor={label.textAnchor}
                    dominantBaseline="central"
                  >
                    {label.subtitle}
                  </text>
                </TreeAction>
              </g>
            )
          })}
        </g>
      )}

      {/* Level 1: Deep forest-green rounded course root badge */}
      <g className="kt-forest-course-info" transform={`translate(0,${captionOffsetY})`}>
        <TreeAction
          label={`课程菜单：${course.name}`}
          onActivate={onRoot}
          onFocus={onFocus}
          className="kt-root"
        >
          <title>{`${course.name} · 点击新建或扩充笔记`}</title>
          <rect
            className="kt-course-root-badge"
            x={-badgeWidth / 2}
            y={-18}
            width={badgeWidth}
            height={38}
            rx={19}
          />
          <g transform={`translate(${-badgeWidth / 2 + 20},1)`} aria-hidden="true" className="kt-course-root-icon">
            <path d="M-5-5.5h8a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 3 5.5h-8v-11Zm2 0v11" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
          </g>
          <text x="8" y="1" textAnchor="middle" dominantBaseline="central" className="kt-course-title kt-botanical-course-title">
            {displayName}
          </text>
          <text y="33" textAnchor="middle" dominantBaseline="central" className="kt-course-root-hint">
            {branches.length ? `${branches.length} 篇笔记 · 点击树根新建或扩充` : '点击树根开始第一篇笔记'}
          </text>
        </TreeAction>
        {onToggleHome && (
          <TreeAction
            disabled={homeBusy}
            label={`${course.learning_state === 'learning' ? '移出首页' : '放到首页'}：${course.name}`}
            onActivate={onToggleHome}
            transform={`translate(${-sideActionOffset},1)`}
            className="kt-home-course-action"
          >
            <title>
              {course.learning_state === 'learning'
                ? '移出首页并设为未开始，保留笔记和阅读进度'
                : '放到首页并设为正在学，最多三棵树'}
            </title>
            <circle r="14" fill={course.learning_state === 'learning' ? '#365a40' : '#faf9f0'} stroke="#9bad88" />
            <path
              d="M-7-1 0-6.5 7-1M-5.5-1.5V6.5H5.5V-1.5M-2 6.5V1.8H2V6.5"
              fill="none"
              stroke={course.learning_state === 'learning' ? '#f7f5ea' : '#526a46'}
              strokeWidth="1.45"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <rect x={-size / 2} y={-size / 2} width={size} height={size} fill="transparent" />
          </TreeAction>
        )}
        {branches.length > 0 && (
          <TreeAction
            label={`查看${course.name}的完整目录`}
            onActivate={onExpandBooks}
            className="kt-course-directory"
            transform={`translate(${sideActionOffset},1)`}
          >
            <title>查看全部笔记和知识点目录</title>
            <circle r="14" fill="#faf9f0" stroke="#b8bda0" />
            <path
              d="M-6.5-4Q-3.2-6.5 0-4Q3.2-6.5 6.5-4V5Q2.8 2.8 0 5Q-3.2 2.8-6.5 5ZM0-4V5"
              fill="none"
              stroke="#526a46"
              strokeWidth="1.35"
            />
            <rect x={-size / 2} y={-size / 2} width={size} height={size} fill="transparent" />
          </TreeAction>
        )}
      </g>
      {preview && (
        <HomeNotePreview
          id={previewId}
          preview={preview}
          courseId={course.course_id}
          layoutKey={viewKey}
          onEnter={keep}
          onLeave={leave}
          onDismiss={dismiss}
        />
      )}
    </g>
  )
})

