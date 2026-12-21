import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { forestLayout, hashId, signature, TREE_SPACING, type SavedSlot, type TreePosition } from './layout'
import { arrangeForestGroves, forestTreeFrame, FOREST_SPACING, FOREST_CAPTION_BOTTOM, FOREST_LAYOUT_VERSION, FOREST_ROOT_CAPTION_Y } from './forestGroveLayout'
import { useForestCamera } from './useForestCamera'
import { BOTANICAL_SPACING, fitPoints, notebookGeometry, overviewLeaves, overviewBranches, sceneInitialCamera, type Point } from './treeGeometry'
import { WatercolorTree } from './WatercolorTree'
import { ForestBotanicalTree } from './ForestBotanicalTree'
import { canopyLeafCenter, forestCanopyGeometry } from './courseCanopyGeometry'
import { computeBotanicalCalloutLayout } from './botanicalCalloutLayout'
import { SingleTreeVines } from './SingleTreeVines'
import { TreeVines, type VineCourseGeometry } from './TreeVines'
import { TreeContents, type TreeContentsSelection } from './TreeContents'
import type { KnowledgeTreeSceneProps } from './sceneTypes'
import { detailInteraction } from './treeInteraction'
import { placeLeafLabels } from './leafLabels'
import { projectNotebookControls } from './notebookControls'
import { useGrowthPlayback } from './growth/useGrowthPlayback'
import { playTreeGrowth } from './growth/paint'
import { growthVisible } from './growth/visibility'
import './knowledge-tree.css'

export type { KnowledgeTreeSceneProps, KnowledgeTreeView } from './sceneTypes'

function frameScene(points: Point[], viewport: { width: number; height: number }, mode: string, padding: number) {
  const top = mode === 'forest-single' ? 34 : mode === 'forest' ? 88 : 0
  const bottom = mode === 'forest-single' ? 148 : mode === 'toolbar' && points.length > 4 ? 54 : top ? 16 : 0
  const frame = fitPoints(points, viewport.width, Math.max(240, viewport.height - top - bottom), padding)
  return { ...frame, y: frame.y + top }
}

export function KnowledgeTreeScene({ courses, trees, mode = 'forest', initialView, onViewChange, focusCourseId, onFocusCourse, search = '', pinnedNoteIds = [], relations = [], selectedRelationId, relationLocation, onVisibleCourseIdsChange, onRoot, onNotebook, onNote, onRelation, onJumpToCourse, className = '', toolbar, bottomControls, bottomCenter, backdrop, onToggleHome, homeBusyCourseId }: KnowledgeTreeSceneProps) {
  const spacing = mode === 'forest' ? FOREST_SPACING : BOTANICAL_SPACING
  const framingMode = mode === 'forest' ? 'forest-single' : toolbar ? 'toolbar' : mode
  const compatibleView = mode !== 'forest' || initialView?.layoutVersion === FOREST_LAYOUT_VERSION ? initialView : undefined
  const host = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ width: initialView?.viewport.width ?? 1100, height: initialView?.viewport.height ?? 760, ready: false })
  const slots = useRef<Record<string, SavedSlot>>(initialView?.slots ?? {})
  const restored = useRef(compatibleView)
  const initialized = useRef(false)
  const contentFramed = useRef(Boolean(compatibleView))
  const firstCamera = useRef<{ x: number; y: number; k: number } | undefined>(undefined)
  const [selection, setSelection] = useState<TreeContentsSelection>()
  const [revealed, setRevealed] = useState(initialView?.revealedNoteId)
  const [relationFocus, setRelationFocus] = useState<{ id: string; points: Point[] }>()
  const rememberRelationRoute = useCallback((id: string, points: Point[]) => setRelationFocus(previous =>
    previous?.id === id && previous.points.length === points.length && previous.points.every((point, i) => point.x === points[i].x && point.y === points[i].y)
      ? previous : { id, points }), [])
  const restoredContents = useRef(initialView?.contents)
  const contentsRestored = useRef(!initialView?.contents)
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const zoomOutputRef = useRef<HTMLOutputElement>(null)
  const initial = useRef(compatibleView?.camera ?? sceneInitialCamera(courses.length, viewport.width, viewport.height))
  const camera = useForestCamera(initial.current, viewport.width, viewport.height, viewport.ready, true, (k) => {
    if (zoomOutputRef.current) zoomOutputRef.current.textContent = `${Math.round(k * 100)}%`
  })
  const activeForestCourse = useMemo(() => {
    if (mode !== 'forest' || !courses.length) return undefined
    return (
      courses.find(course => course.course_id === focusCourseId) ??
      courses.find(course => course.learning_state === 'learning') ??
      courses[0]
    )
  }, [mode, courses, focusCourseId])
  const positions = useMemo<TreePosition[]>(() => {
    if (mode === 'forest') {
      if (!activeForestCourse) return []
      return [{
        course: activeForestCourse,
        x: 0,
        y: 0,
        seed: hashId(activeForestCourse.course_id),
        grove: 0,
        captionY: FOREST_ROOT_CAPTION_Y,
      }]
    }
    // Home preserves the caller's recency order.
    const raw = mode === 'home'
      ? courses.map((course, index) => ({ course, x: 280 + index * TREE_SPACING, y: 790, seed: index }))
      : forestLayout(courses, slots.current)
    for (const tree of raw) slots.current[tree.course.course_id] = { x: tree.x, signature: signature(tree.course) }
    return mode === 'home'
      ? raw.map(tree => ({ ...tree, x: (tree.x - 280) / TREE_SPACING * spacing + spacing / 2 }))
      : arrangeForestGroves(raw, spacing)
  }, [courses, mode, spacing, activeForestCourse])
  const treeMap = useMemo(() => new Map(trees.map(tree => [tree.course_id, tree])), [trees])
  const branchMap = useMemo(() => new Map(trees.map(tree => [tree.course_id, tree.notebooks.filter(book => book.course_id === tree.course_id).sort((a, b) => a.tree_slot - b.tree_slot).map(notebookGeometry)])), [trees])
  const focusPins = useMemo(() => new Set(revealed ? [revealed] : []), [revealed])
  useEffect(() => {
    if (contentsRestored.current || !restoredContents.current) return
    const saved = restoredContents.current
    const directory = treeMap.get(saved.courseId)
    const course = courses.find(course => course.course_id === saved.courseId)
    if (!directory || !course) return
    contentsRestored.current = true
    setSelection({ courseId: saved.courseId, courseName: course.name, books: directory.notebooks, notebookId: saved.notebookId && directory.notebooks.some(book => book.id === saved.notebookId) ? saved.notebookId : undefined, trigger: null })
  }, [treeMap, courses])
  const pins = useMemo(() => new Set([...pinnedNoteIds, ...focusPins]), [pinnedNoteIds, focusPins])
  const canopies = useMemo(() => new Map(positions.map(tree => [tree.course.course_id, forestCanopyGeometry(tree.course.course_id, branchMap.get(tree.course.course_id) ?? [], pins, search, selection?.notebookId)])), [positions, branchMap, pins, search, selection?.notebookId])
  const calloutMap = useMemo(() => {
    if (mode !== 'forest') return new Map()
    return new Map(positions.map(tree => [tree.course.course_id, computeBotanicalCalloutLayout(canopies.get(tree.course.course_id)!)]))
  }, [mode, positions, canopies])
  const vineCourses = useMemo(() => new Map<string, VineCourseGeometry>(positions.map(tree => {
    const id = tree.course.course_id
    const position = { x: tree.x, y: tree.y, grove: tree.grove }
    return [id, mode === 'forest'
      ? { ...position, canopy: canopies.get(id)! }
      : { ...position, branches: new Map(overviewBranches(branchMap.get(id) ?? [], pins, search).map(branch => [branch.book.id, branch.anchor])) }]
  })), [positions, mode, canopies, branchMap, pins, search])
  const leafExclusions = useMemo(() => mode === 'forest' ? positions.flatMap(tree => [
    { rect: { x: tree.x - 290, y: (tree.captionY ?? tree.y + 76) - 36, width: 580, height: FOREST_CAPTION_BOTTOM + 36 } },
    ...(canopies.get(tree.course.course_id)?.items ?? []).flatMap(item => item.leaves.map(leaf => {
      const center = canopyLeafCenter(leaf)
      return { center: { x: tree.x + center.x, y: tree.y + center.y }, radius: 51 }
    })),
  ]) : [], [positions, canopies, mode])
  const endpoints = useMemo(() => {
    const result = new Map<string, Point>()
    if (mode === 'forest') {
      for (const tree of positions) for (const item of canopies.get(tree.course.course_id)?.items ?? []) for (const leaf of item.leaves) {
        result.set(leaf.section.id, { x: tree.x + leaf.stem.x, y: tree.y + leaf.stem.y })
      }
      return result
    }
    for (const tree of positions) for (const branch of overviewBranches(branchMap.get(tree.course.course_id) ?? [], pins, search)) for (const leaf of overviewLeaves(branch, pins, search, selection?.notebookId === branch.book.id)) result.set(leaf.section.id, { x: tree.x + leaf.x, y: tree.y + leaf.y - 25 })
    return result
  }, [positions, branchMap, pins, search, selection?.notebookId, mode, canopies])
  const locatingCourses = useMemo(() => {
    const relation = relations.find(row => row.id === relationLocation?.id && row.status === 'confirmed' && !row.stale)
    return new Set(relation ? [relation.source_course_id, relation.target_course_id] : [])
  }, [relations, relationLocation?.id])
  const visible = useMemo(() => {
    if (mode === 'forest') return positions
    const left = -camera.camera.x / camera.camera.k - BOTANICAL_SPACING
    const right = (viewport.width - camera.camera.x) / camera.camera.k + BOTANICAL_SPACING
    return positions.filter(tree => tree.x + 300 >= left && tree.x - 300 <= right || locatingCourses.has(tree.course.course_id) || tree.course.course_id === focusCourseId || (branchMap.get(tree.course.course_id) ?? []).some(branch => branch.leaves.some(leaf => pins.has(leaf.section.id))))
  }, [mode, positions, camera.camera.x, camera.camera.k, viewport.width, focusCourseId, branchMap, pins, locatingCourses])
  const visibleKey = visible.map(tree => tree.course.course_id).join('|')
  const visibleCallback = useRef(onVisibleCourseIdsChange)
  visibleCallback.current = onVisibleCourseIdsChange
  useEffect(() => { visibleCallback.current?.(visibleKey ? visibleKey.split('|') : []) }, [visibleKey])
  const growth = useGrowthPlayback(trees, visibleKey ? visibleKey.split('|') : [], courses.map(course => course.course_id))
  const growingBooks = growth.books
  const growingNotes = growth.sections
  useEffect(() => {
    if (!growth.courses.size && !growth.books.size && !growth.sections.size) return
    const root = camera.sceneRef.current
    if (!root || !root.animate || document.visibilityState === 'hidden' || !growthVisible(root)
      || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      || document.querySelector('[role="dialog"], .modal-backdrop')) return
    root.classList.add('kt-growth-managed')
    const playbacks: Array<ReturnType<typeof playTreeGrowth>> = []
    if (growth.books.size || growth.sections.size) {
      playbacks.push(playTreeGrowth(root, { course: false, books: growth.books, notes: growth.sections }))
    }
    for (const tree of root.querySelectorAll<SVGGElement>('[data-course-id]')) {
      if (tree.dataset.courseId && growth.courses.has(tree.dataset.courseId) && growthVisible(tree)) {
        playbacks.push(playTreeGrowth(tree, { course: true, books: new Set(), notes: new Set() }))
      }
    }
    const finish = () => { for (const playback of playbacks) playback.finish() }
    const visibility = () => { if (document.visibilityState === 'hidden') finish() }
    root.addEventListener('pointerdown', finish, true)
    root.addEventListener('focusin', finish, true)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      root.removeEventListener('pointerdown', finish, true)
      root.removeEventListener('focusin', finish, true)
      document.removeEventListener('visibilitychange', visibility)
      finish()
      root.classList.remove('kt-growth-managed')
    }
  }, [growth, camera.sceneRef])
  useLayoutEffect(() => {
    if (!host.current) return
    const measure = () => {
      const rect = host.current?.getBoundingClientRect()
      if (rect && rect.width > 0 && rect.height > 0) setViewport(previous => previous.width === rect.width && previous.height === rect.height && previous.ready ? previous : { width: rect.width, height: rect.height, ready: true })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(host.current)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  useEffect(() => {
    if (!viewport.ready || !courses.length) return
    const initialFrame = sceneInitialCamera(courses.length, viewport.width, viewport.height)
    const initialCourses = positions.slice(0, mode === 'forest' ? (courses.length <= 6 ? courses.length : 4) : initialFrame.visibleCount)
    const directoriesReady = initialCourses.every(tree => treeMap.has(tree.course.course_id))
    if (initialized.current) {
      if (contentFramed.current || !directoriesReady) return
      contentFramed.current = true
      const previous = firstCamera.current, current = camera.cameraRef.current
      // Lazy content gets one first frame only while the reader has left the
      // original camera untouched. Returning and user movement always win.
      if (!previous || previous.x !== current.x || previous.y !== current.y || previous.k !== current.k) return
    }
    initialized.current = true
    if (restored.current) {
      camera.move({ ...restored.current.camera, x: restored.current.camera.x + (viewport.width - restored.current.viewport.width) / 2, y: restored.current.camera.y + (viewport.height - restored.current.viewport.height) / 2 })
    } else {
      const points = initialCourses.flatMap(tree => {
        if (mode === 'forest') {
          const layout = calloutMap.get(tree.course.course_id)
          const bounds = layout?.bounds ?? canopies.get(tree.course.course_id)!.bounds
          return forestTreeFrame(tree, bounds)
        }
        const branches = (branchMap.get(tree.course.course_id) ?? []).slice(0, 6)
        const items = branches.map(branch => ({ branch, leaves: overviewLeaves(branch, new Set(), '') }))
        const controls = projectNotebookControls(items, initialFrame.k)
        const labels = placeLeafLabels(items, initialFrame.k, controls)
        const rectangles = [...labels.map(label => label.rect), ...[...controls.values()].flatMap(control => [control.title, control.directory])]
        // Home frames the real canopy, which may have only one or two books.
        // Reserve the full course card below the roots before lazy data arrives.
        const crown = mode === 'home' ? Math.min(-490, ...branches.map(branch => branch.anchor.y - 175), ...items.flatMap(item => item.leaves.map(leaf => leaf.y - 95))) : -735
        const bottom = mode === 'home' ? ((branchMap.get(tree.course.course_id)?.length ?? 0) > 6 ? 184 : 85) : 65
        return [{ x: tree.x - 310, y: tree.y + crown }, { x: tree.x + 310, y: tree.y + bottom }, ...rectangles.flatMap(rect => [{ x: tree.x + rect.x, y: tree.y + rect.y }, { x: tree.x + rect.x + rect.width, y: tree.y + rect.y + rect.height }])]
      })
      const frame = points.length ? frameScene(points, viewport, framingMode, mode === 'forest' ? 42 : 30) : initialFrame
      camera.move(frame)
      firstCamera.current = frame
      if (directoriesReady) contentFramed.current = true
    }
  }, [viewport, camera.move, courses.length, positions, branchMap, treeMap, mode, canopies, calloutMap, framingMode])
  const callback = useRef(onViewChange)
  callback.current = onViewChange
  const rememberView = () => {
    if (viewport.ready) callback.current?.({ layoutVersion: mode === 'forest' ? FOREST_LAYOUT_VERSION : undefined, camera: { ...camera.cameraRef.current }, viewport: { width: viewport.width, height: viewport.height }, slots: { ...slots.current }, focusedCourseId: focusCourseId,
      contents: selection ? { courseId: selection.courseId, notebookId: selection.notebookId } : !contentsRestored.current ? restoredContents.current : undefined,
      revealedNoteId: revealed,
    })
  }
  useEffect(() => {
    const timer = window.setTimeout(rememberView, 160)
    return () => {
      window.clearTimeout(timer)
      rememberView()
    }
  }, [camera.camera, viewport, focusCourseId, selection, revealed, trees])
  const focusTree = useCallback((tree: TreePosition) => {
    if (mode === 'forest') {
      const layout = calloutMap.get(tree.course.course_id)
      const bounds = layout?.bounds ?? canopies.get(tree.course.course_id)!.bounds
      const frame = frameScene(forestTreeFrame(tree, bounds), viewport, framingMode, 42)
      camera.move(frame)
      return
    }
    const branches = branchMap.get(tree.course.course_id) ?? []
    const items = branches.slice(0, 6).map(branch => ({ branch, leaves: overviewLeaves(branch, new Set(), '') }))
    const zoom = Math.max(.5, camera.cameraRef.current.k)
    const controls = projectNotebookControls(items, zoom)
    const labels = placeLeafLabels(items, zoom, controls)
    const rectangles = [...labels.map(label => label.rect), ...[...controls.values()].flatMap(control => [control.title, control.directory])]
    const bottom = mode === 'home' ? (branches.length > 6 ? 184 : 85) : 65
    const points = [{ x: tree.x - 310, y: tree.y - 735 }, { x: tree.x + 310, y: tree.y + bottom }, ...branches.slice(0, 6).flatMap(branch => branch.leaves.slice(0, 6).map(leaf => ({ x: tree.x + leaf.x, y: tree.y + leaf.y - 65 }))), ...rectangles.flatMap(rect => [{ x: tree.x + rect.x, y: tree.y + rect.y }, { x: tree.x + rect.x + rect.width, y: tree.y + rect.y + rect.height }])]
    const framed = fitPoints(points, viewport.width, viewport.height, 30)
    // Course overview controls promise to enter an operable detail view. On a
    // short canvas preserve the root and let the user pan the upper canopy.
    camera.move(framed.k >= .5 ? framed : { k: .75, x: viewport.width / 2 - tree.x * .75, y: viewport.height * .82 - tree.y * .75 })
  }, [branchMap, camera.move, viewport.width, viewport.height, mode, canopies, calloutMap, framingMode])
  const previousFocus = useRef(initialView?.focusedCourseId ?? activeForestCourse?.course_id)
  const pendingFocusDir = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (mode === 'forest') {
      const tree = positions[0]
      if (!tree || !viewport.ready) return
      const id = tree.course.course_id
      const hasDirectory = treeMap.has(id)
      if (previousFocus.current !== id) {
        focusTree(tree)
        previousFocus.current = id
        pendingFocusDir.current = hasDirectory ? undefined : id
      } else if (pendingFocusDir.current === id && hasDirectory) {
        focusTree(tree)
        pendingFocusDir.current = undefined
      }
      return
    }
    if (!focusCourseId) previousFocus.current = undefined
    if (focusCourseId && previousFocus.current !== focusCourseId) {
      const tree = positions.find(tree => tree.course.course_id === focusCourseId)
      if (tree && viewport.ready) { focusTree(tree); previousFocus.current = focusCourseId }
    }
  }, [mode, focusCourseId, positions, viewport.ready, focusTree, treeMap])
  const lastRevealed = useRef(compatibleView?.revealedNoteId)
  useEffect(() => {
    if (!revealed) { lastRevealed.current = undefined; return }
    if (!viewport.ready || revealed === lastRevealed.current) return
    const point = endpoints.get(revealed)
    if (!point) return
    camera.move(frameScene([point], viewport, framingMode, 100))
    lastRevealed.current = revealed
  }, [revealed, endpoints, viewport, camera.move, framingMode])
  const lastLocated = useRef<KnowledgeTreeSceneProps['relationLocation']>(undefined)
  useEffect(() => {
    if (!relationLocation) { lastLocated.current = undefined; return }
    if (!viewport.ready || relationFocus?.id !== relationLocation.id
      || lastLocated.current?.id === relationLocation.id && lastLocated.current.request === relationLocation.request) return
    camera.move(frameScene(relationFocus.points, viewport, framingMode, 100))
    lastLocated.current = relationLocation
  }, [relationLocation, relationFocus, viewport, camera.move, framingMode])
  const closeContents = () => {
    const trigger = selection?.trigger
    contentsRestored.current = true
    setSelection(undefined)
    if (!revealed && (trigger instanceof SVGElement || trigger instanceof HTMLElement)) trigger.focus()
    else camera.svgRef.current?.focus()
  }
  const allBooks = (courseId: string) => treeMap.get(courseId)?.notebooks ?? []
  const openContents = (courseId: string, courseName: string, notebookId?: string) => setSelection({ courseId, courseName, books: allBooks(courseId), notebookId, trigger: document.activeElement })
  const pointVisible = (point: Point) => point.x * camera.cameraRef.current.k + camera.cameraRef.current.x > 48 && point.x * camera.cameraRef.current.k + camera.cameraRef.current.x < viewport.width - 48 && point.y * camera.cameraRef.current.k + camera.cameraRef.current.y > 72 && point.y * camera.cameraRef.current.k + camera.cameraRef.current.y < viewport.height - 48
  const fit = () => camera.move(frameScene(positions.flatMap(tree => {
    if (mode === 'forest') {
      const layout = calloutMap.get(tree.course.course_id)
      const bounds = layout?.bounds ?? canopies.get(tree.course.course_id)!.bounds
      return forestTreeFrame(tree, bounds)
    }
    return [{ x: tree.x - 280, y: tree.y - 735 }, { x: tree.x + 280, y: tree.y + ((branchMap.get(tree.course.course_id)?.length ?? 0) > 6 ? 184 : 85) }]
  }), viewport, framingMode, mode === 'forest' ? 42 : 30))
  const controls = <div className="kt-camera-controls" role="group" aria-label="知识树画布控制">
      {mode !== 'forest' && <button aria-label="向左浏览课程" onClick={() => camera.pan(spacing * camera.camera.k)}>‹</button>}
      <button aria-label="缩小知识树" onClick={() => camera.scale(1 / 1.2)}>−</button>
      <output ref={zoomOutputRef} aria-label="知识树缩放">{Math.round(camera.camera.k * 100)}%</output>
      <button aria-label="放大知识树" onClick={() => camera.scale(1.2)}>+</button>
      <button aria-label={mode === 'forest' ? '适应当前知识树' : '适应全部课程'} onClick={fit}>适应</button>
      {mode !== 'forest' && <button aria-label="向右浏览课程" onClick={() => camera.pan(-spacing * camera.camera.k)}>›</button>}
    </div>
  const scene = <div ref={host} className={`knowledge-tree-scene ${className}`} data-scene-mode={mode}>
    {backdrop}
    {!toolbar && mode !== 'forest' && controls}
    <svg ref={camera.svgRef} width="100%" height="100%" className="kt-canvas" aria-label="课程知识树，拖动画布或使用方向键浏览" tabIndex={0}
      onMouseDownCapture={event => { drag.current = { x: event.clientX, y: event.clientY, moved: false } }}
      onMouseMoveCapture={event => { if (drag.current && Math.hypot(event.clientX - drag.current.x, event.clientY - drag.current.y) > 6) drag.current.moved = true }}
      onTouchStartCapture={event => { const touch = event.touches[0]; if (touch) drag.current = { x: touch.clientX, y: touch.clientY, moved: false } }}
      onTouchMoveCapture={event => { const touch = event.touches[0]; if (touch && drag.current && Math.hypot(touch.clientX - drag.current.x, touch.clientY - drag.current.y) > 6) drag.current.moved = true }}
      onClickCapture={event => { if (drag.current?.moved) { event.preventDefault(); event.stopPropagation() }; drag.current = null }}
      onKeyDown={event => {
        if (event.target !== event.currentTarget) return
        const arrows: Record<string, [number, number]> = { ArrowLeft: [100, 0], ArrowRight: [-100, 0], ArrowUp: [0, 100], ArrowDown: [0, -100] }
        if (arrows[event.key]) { event.preventDefault(); camera.pan(...arrows[event.key]) }
        if (event.key === '+' || event.key === '=') camera.scale(1.2)
        if (event.key === '-') camera.scale(1 / 1.2)
        if (event.key === 'Escape') { setRevealed(undefined); fit() }
      }}>
      <g ref={camera.sceneRef}>
        {mode === 'forest' ? (
          visible[0] && relations.length > 0 && (
            <SingleTreeVines
              courseId={visible[0].course.course_id}
              treeX={visible[0].x}
              treeY={visible[0].y}
              canopy={canopies.get(visible[0].course.course_id)!}
              callouts={calloutMap.get(visible[0].course.course_id)!}
              relations={relations}
              selectedId={selectedRelationId}
              locatedRelationId={relationLocation?.id}
              onJumpToCourse={onJumpToCourse}
              onRelation={onRelation}
            />
          )
        ) : (
          <TreeVines relations={relations} courseGeometry={vineCourses} layout="row" leafExclusions={leafExclusions} viewKey={`${camera.camera.x},${camera.camera.y},${camera.camera.k}`} zoom={camera.camera.k} selectedId={selectedRelationId} locatedRelationId={relationLocation?.id} onLocatedRoute={rememberRelationRoute} onRelation={onRelation} />
        )}
        {visible.map(tree => {
          if (mode === 'forest') {
            return (
              <g key={tree.course.course_id} className="kt-single-tree-stage">
                <ForestBotanicalTree
                  tree={tree}
                  canopy={canopies.get(tree.course.course_id)!}
                  callouts={calloutMap.get(tree.course.course_id)}
                  viewKey={`${camera.camera.x},${camera.camera.y},${camera.camera.k}`}
                  garden={false}
                  branches={branchMap.get(tree.course.course_id) ?? []}
                  zoom={camera.camera.k}
                  pins={pins}
                  growingNotes={growingNotes}
                  growingBooks={growingBooks}
                  search={search}
                  expandedBookId={selection?.notebookId}
                  onToggleHome={onToggleHome ? () => onToggleHome(tree.course.course_id) : undefined}
                  homeBusy={Boolean(homeBusyCourseId)}
                  onRoot={() => { rememberView(); onRoot(tree.course.course_id) }}
                  onNotebook={book => { rememberView(); onNotebook(tree.course.course_id, book.id) }}
                  onNote={(book, section) => { rememberView(); onNote(tree.course.course_id, book.id, section) }}
                  onExpand={book => openContents(tree.course.course_id, tree.course.name, book.id)}
                  onExpandBooks={() => openContents(tree.course.course_id, tree.course.name)}
                  onFocus={() => { onFocusCourse?.(tree.course.course_id); focusTree(tree) }}
                  onReveal={leaf => { const point = { x: tree.x + leaf.x, y: tree.y + leaf.y - 25 }; if (!pointVisible(point)) camera.move(fitPoints([point], viewport.width, viewport.height, 100)) }}
                />
              </g>
            )
          }
          return <WatercolorTree key={tree.course.course_id} tree={tree} garden={mode === 'home'} branches={branchMap.get(tree.course.course_id) ?? []} zoom={camera.camera.k} pins={pins} growingNotes={growingNotes} growingBooks={growingBooks} search={search} expandedBookId={selection?.notebookId}
          onRoot={() => { rememberView(); onRoot(tree.course.course_id) }} onNotebook={book => { rememberView(); onNotebook(tree.course.course_id, book.id) }} onNote={(book, section) => { rememberView(); onNote(tree.course.course_id, book.id, section) }}
          onExpand={book => openContents(tree.course.course_id, tree.course.name, book.id)} onExpandBooks={() => openContents(tree.course.course_id, tree.course.name)}
          onFocus={() => { onFocusCourse?.(tree.course.course_id); if (!detailInteraction(camera.cameraRef.current.k) || !pointVisible({ x: tree.x, y: tree.captionY ?? tree.y })) focusTree(tree) }}
          onReveal={leaf => { const point = { x: tree.x + leaf.x, y: tree.y + leaf.y - 25 }; if (!pointVisible(point)) camera.move(fitPoints([point], viewport.width, viewport.height, 100)) }} />
        })}
      </g>
    </svg>
    {!courses.length && <p className="kt-empty">创建课程后，在树根开始第一本笔记。</p>}
    <div className="kt-bottom-controls">
      {mode !== 'forest' && !detailInteraction(camera.camera.k) && courses.length > 0 && <div className="kt-overview-controls" role="group" aria-label="课程概览，选择课程放大查看">
        {visible.map(tree => <button key={tree.course.course_id} onClick={() => { onFocusCourse?.(tree.course.course_id); focusTree(tree) }} aria-label={`聚焦课程：${tree.course.name}`}>{tree.course.name}<span>放大查看</span></button>)}
      </div>}
      <div className="kt-bottom-left">{bottomControls}</div>
      <div className="kt-bottom-center">
        {bottomCenter}
        <p className="kt-hint">根部创建或扩充 · 枝干继续阅读 · 叶片打开知识点</p>
      </div>
      <div className="kt-bottom-right">{!toolbar && mode === 'forest' && controls}</div>
    </div>
    {selection && <TreeContents selection={{ ...selection, books: allBooks(selection.courseId) }} onClose={closeContents} onNotebook={(courseId, notebookId) => { rememberView(); onNotebook(courseId, notebookId) }} onNote={(courseId, notebookId, section) => { rememberView(); onNote(courseId, notebookId, section) }} onReveal={(_courseId, noteId) => setRevealed(noteId)} />}
  </div>
  return toolbar ? <div className="kt-workspace"><div className="kt-toolbar">{toolbar}{controls}</div>{scene}</div> : scene
}
