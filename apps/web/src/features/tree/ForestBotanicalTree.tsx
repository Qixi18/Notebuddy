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
  const displayName = titleGlyphs.length > 18 ? `${titleGlyphs.slice(0, 17).join('')}…` : course.name
  const titleWidth = Math.min(420, Math.max(180, displayName.length * 26 + 44))
  const actionsY = 54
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

      {/* Level 3: Outer-margin frameless knowledge-point callouts with hairline leaders */}
      {callouts.leafCallouts.length > 0 && (
        <g className="kt-botanical-callouts" aria-label="知识点标注">
          {callouts.leafCallouts.map(callout => {
            const noteId = callout.leaf.section.id
            const dimmed = Boolean(activeBookId && activeBookId !== callout.book.id)
            const isHighlighted = highlighted.has(noteId)
            const hitX = callout.side < 0 ? callout.labelX - 180 : callout.labelX - 6
            return (
              <g
                key={noteId}
                className={`kt-leaf-callout${dimmed ? ' is-dimmed' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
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
                <circle className="kt-leaf-leader-dot" cx={callout.dot.x} cy={callout.dot.y} r="2.6" />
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
                  <rect x={hitX} y={callout.labelY - 13} width="186" height="26" rx="4" fill="transparent" />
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

      {/* Level 2: Frameless forest-green notebook titles alongside primary branches */}
      {callouts.branchLabels.length > 0 && (
        <g className="kt-botanical-branches" aria-label="笔记主枝干标题">
          {callouts.branchLabels.map(label => {
            const dimmed = Boolean(activeBookId && activeBookId !== label.book.id)
            const focused = Boolean(activeBookId && activeBookId === label.book.id)
            const hitX = label.side < 0 ? label.x - 170 : label.x - 8
            return (
              <g
                key={label.book.id}
                className={`kt-branch-callout${dimmed ? ' is-dimmed' : ''}${focused ? ' is-focused' : ''}`}
                data-branch-label-book-id={label.book.id}
                onMouseEnter={() => setHoveredBookId(label.book.id)}
                onMouseLeave={() => setHoveredBookId(undefined)}
              >
                <line
                  className="kt-branch-label-tick"
                  x1={label.anchorPoint.x}
                  y1={label.anchorPoint.y}
                  x2={label.x - label.side * 6}
                  y2={label.y}
                />
                <circle className="kt-branch-label-dot" cx={label.anchorPoint.x} cy={label.anchorPoint.y} r="3.2" />
                <TreeAction
                  className="kt-branch-callout-action"
                  label={`继续阅读笔记：${label.book.title}`}
                  onActivate={() => onNotebook(label.book)}
                  onFocus={() => setHoveredBookId(label.book.id)}
                >
                  <title>{`${label.book.title} · 点击继续阅读`}</title>
                  <rect x={hitX} y={label.y - 16} width="178" height="32" rx="6" fill="transparent" />
                  <text
                    className="kt-branch-callout-text"
                    x={label.x}
                    y={label.y}
                    textAnchor={label.textAnchor}
                    dominantBaseline="central"
                  >
                    {label.displayTitle}
                  </text>
                </TreeAction>
              </g>
            )
          })}
        </g>
      )}

      {/* Level 1: Frameless botanical course title beneath roots */}
      <g className="kt-forest-course-info" transform={`translate(0,${captionOffsetY})`}>
        <TreeAction
          label={`课程菜单：${course.name}`}
          onActivate={onRoot}
          onFocus={onFocus}
          className="kt-root"
        >
          <title>{`${course.name} · 点击新建或扩充笔记`}</title>
          <rect x={-titleWidth / 2} y={-24} width={titleWidth} height={58} rx="12" fill="transparent" />
          <line className="kt-course-ornament" x1={-Math.min(120, titleWidth * 0.34)} y1={-16} x2={Math.min(120, titleWidth * 0.34)} y2={-16} />
          <circle className="kt-course-ornament-dot" cx="0" cy="-16" r="2.2" />
          <text y="8" textAnchor="middle" dominantBaseline="central" className="kt-course-title kt-botanical-course-title">
            {displayName}
          </text>
          <text y="31" textAnchor="middle" dominantBaseline="central" className="kt-course-root-hint">
            {branches.length ? `${branches.length} 篇笔记 · 点击树根新建或扩充` : '点击树根开始第一篇笔记'}
          </text>
        </TreeAction>
        {onToggleHome && (
          <TreeAction
            disabled={homeBusy}
            label={`${course.learning_state === 'learning' ? '移出首页' : '放到首页'}：${course.name}`}
            onActivate={onToggleHome}
            transform={`translate(-44,${actionsY})`}
            className="kt-home-course-action"
          >
            <title>
              {course.learning_state === 'learning'
                ? '移出首页并设为未开始，保留笔记和阅读进度'
                : '放到首页并设为正在学，最多三棵树'}
            </title>
            <circle r="15" fill={course.learning_state === 'learning' ? '#365a40' : '#faf9f0'} stroke="#9bad88" />
            <path
              d="M-8-1 0-7 8-1M-6-1.5V7H6V-1.5M-2.2 7V1.8H2.2V7"
              fill="none"
              stroke={course.learning_state === 'learning' ? '#f7f5ea' : '#526a46'}
              strokeWidth="1.5"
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
            transform={`translate(44,${actionsY})`}
          >
            <title>查看全部笔记和知识点目录</title>
            <circle r="15" fill="#faf9f0" stroke="#b8bda0" />
            <path
              d="M-7-4.5Q-3.5-7 0-4.5Q3.5-7 7-4.5V5.5Q3 3 0 5.5Q-3.5 3-7 5.5ZM0-4.5V5.5"
              fill="none"
              stroke="#526a46"
              strokeWidth="1.4"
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
