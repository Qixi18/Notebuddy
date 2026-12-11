import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { matchPath, useLocation } from 'react-router-dom'

import { api } from '../../api'
import { getExpectedUserId } from '../../api/http'
import { useConversation } from '../conversation/useConversation'
import { resolveConversationCourseId } from './currentCourse'
import { readStorage, writeStorage } from '../../utils/safeStorage'
import type { Course, Job, KnowledgeGraph, Material, NotebookSummary, Page } from '../../types'

const emptyGraph: KnowledgeGraph = { nodes: [], edges: [] }
const assistantCourseStorageKey = () => {
  const ownerId = getExpectedUserId()
  return ownerId ? `notebuddy.user.${encodeURIComponent(ownerId)}.assistant.course` : 'notebuddy.assistant.course'
}
type AssistantNotebook = Pick<NotebookSummary, 'id' | 'title'>
type AssistantSelection = { page: string; courseId: string; notebook?: AssistantNotebook }

export function useWorkspaceState() {
  const location = useLocation()
  const courseId = matchPath('/courses/:courseId/*', location.pathname)?.params.courseId
  const routeNotebookId = matchPath('/courses/:courseId/notebooks/:notebookId', location.pathname)?.params.notebookId
    ?? matchPath('/notebooks/unbound/:notebookId', location.pathname)?.params.notebookId
  const isAssistantPage = Boolean(matchPath('/courses/:courseId/assistant', location.pathname))
  const assistantPage = courseId || routeNotebookId ? location.pathname : ''
  const currentCourseId = useRef(courseId)
  currentCourseId.current = courseId
  const [courses, setCourses] = useState<Course[]>([])
  const [assistantCourseId, setAssistantCourseId] = useState(() => readStorage(assistantCourseStorageKey()) ?? undefined)
  const [assistantSelection, setAssistantSelection] = useState<AssistantSelection>()
  const [coursesLoading, setCoursesLoading] = useState(true)
  const [courseContentLoading, setCourseContentLoading] = useState(false)
  const [materials, setMaterials] = useState<Material[]>([])
  const [selectedMaterialId, setSelectedMaterialId] = useState<string>()
  const currentMaterialId = useRef(selectedMaterialId)
  currentMaterialId.current = selectedMaterialId
  const [pages, setPages] = useState<Page[]>([])
  const [selectedPageNumber, setSelectedPageNumber] = useState<number>()
  const requestedSourcePage = useRef<{ materialId: string; page: number | undefined } | undefined>(undefined)
  const openMaterialSource = useCallback((materialId: string, page: number | undefined) => {
    requestedSourcePage.current = currentMaterialId.current === materialId ? undefined : { materialId, page }
    setSelectedMaterialId(materialId)
    setSelectedPageNumber(page)
  }, [])
  const [graph, setGraph] = useState<KnowledgeGraph>(emptyGraph)
  const [job, setJob] = useState<Job>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [documentDirty, setDocumentDirty] = useState(false)

  const course = courses.find((item) => item.id === courseId)
  const selection = !isAssistantPage && assistantSelection?.page === assistantPage
    && courses.some((item) => item.id === assistantSelection.courseId) ? assistantSelection : undefined
  const selectedAssistantNotebook = selection?.notebook
  const assistantNotebookId = selection ? selectedAssistantNotebook?.id ?? null : routeNotebookId ?? null
  // 首次打开沿用页面上下文；显式选中的范围只用于悬浮答疑，不改变页面本身。
  const conversationCourseId = selection?.courseId ?? courseId ?? (routeNotebookId ? undefined
    : courses.find((item) => item.id === assistantCourseId)?.id ?? resolveConversationCourseId(undefined, courses, readStorage))
  const selectAssistantCourse = useCallback((id: string) => {
    if (!courses.some((item) => item.id === id)) return
    setAssistantSelection({ page: assistantPage, courseId: id })
    if (!assistantPage) {
      setAssistantCourseId(id)
      writeStorage(assistantCourseStorageKey(), id)
    }
  }, [assistantPage, courses])
  const selectAssistantNotebook = useCallback((notebook: AssistantNotebook | undefined, targetCourseId = conversationCourseId) => {
    if (!targetCourseId || !courses.some((item) => item.id === targetCourseId)) return
    setAssistantSelection({ page: assistantPage, courseId: targetCourseId, notebook })
  }, [assistantPage, conversationCourseId, courses])
  // Notebook routes own their transcript directly. An unbound Notebook must
  // never inherit the most recently visited course as a synthetic owner.
  const conversation = useConversation(
    assistantNotebookId ? undefined : conversationCourseId,
    assistantNotebookId ?? undefined,
  )

  useEffect(() => {
    if (!courseId || !course) return
    let active = true
    void api.visitCourse(courseId).then(({ last_opened_at }) => {
      if (!active) return
      setCourses(current => current.map(item => item.id === courseId ? { ...item, last_opened_at } : item))
      const ownerId = getExpectedUserId()
      const key = ownerId
        ? `notebuddy.user.${encodeURIComponent(ownerId)}.course.${courseId}.lastVisited`
        : `notebuddy.course.${courseId}.lastVisited`
      try { localStorage.setItem(key, last_opened_at) } catch { /* Server remains the recency source. */ }
    }).catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : '课程访问时间保存失败') })
    return () => { active = false }
  }, [courseId, course?.id, location.pathname])

  const refreshCourses = useCallback(async () => {
    try {
      setCoursesLoading(true)
      setCourses(await api.listCourses())
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '课程读取失败')
    } finally {
      setCoursesLoading(false)
    }
  }, [])

  const refreshMaterials = useCallback(async (id: string) => {
    const next = await api.listMaterials(id)
    if (currentCourseId.current !== id) return
    setMaterials(next)
    setSelectedMaterialId((current) => current && next.some((item) => item.id === current) ? current : next[0]?.id)
  }, [])

  const refreshPages = useCallback(async (id: string) => {
    const next = await api.listPages(id)
    if (currentMaterialId.current !== id) return
    setPages(next)
    const target = requestedSourcePage.current?.materialId === id ? requestedSourcePage.current.page : undefined
    setSelectedPageNumber((current) => {
      const desired = target ?? current
      return desired && next.some((page) => page.page_number === desired) ? desired : next[0]?.page_number
    })
    if (requestedSourcePage.current?.materialId === id) requestedSourcePage.current = undefined
  }, [])

  const refreshGraph = useCallback(async (id: string) => {
    const next = await api.getKnowledgeGraph(id)
    if (currentCourseId.current === id) setGraph(next)
  }, [])

  useEffect(() => { void refreshCourses() }, [refreshCourses])

  useEffect(() => {
    let active = true
    setMaterials([])
    setPages([])
    setGraph(emptyGraph)
    setSelectedMaterialId(undefined)
    setSelectedPageNumber(undefined)
    requestedSourcePage.current = undefined
    setJob(undefined)
    setCourseContentLoading(Boolean(courseId))

    if (!courseId) return () => { active = false }

    void Promise.all([
      api.listMaterials(courseId),
      api.getKnowledgeGraph(courseId),
    ]).then(([nextMaterials, nextGraph]) => {
      if (!active) return
      setMaterials(nextMaterials)
      setSelectedMaterialId(nextMaterials[0]?.id)
      setGraph(nextGraph)
      setError(undefined)
      setCourseContentLoading(false)
    }).catch((cause: unknown) => {
      if (!active) return
      setCourseContentLoading(false)
      const message = cause instanceof Error ? cause.message : '课程内容读取失败'
      if (message.includes('课程不存在')) {
        setError(undefined)
        return
      }
      setError(message)
    })

    return () => { active = false }
  }, [courseId])

  useEffect(() => {
    let active = true
    setPages([])
    setSelectedPageNumber(requestedSourcePage.current?.materialId === selectedMaterialId ? requestedSourcePage.current?.page : undefined)
    setJob(undefined)
    if (!selectedMaterialId) return () => { active = false }
    void refreshPages(selectedMaterialId).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '页面读取失败')
    })
    void api.getLatestMaterialJob(selectedMaterialId).then((latestJob) => { if (active) setJob(latestJob) }).catch(() => { if (active) setJob(undefined) })
    return () => { active = false }
  }, [selectedMaterialId, refreshPages])

  useEffect(() => {
    if (!job || job.status === 'completed' || job.status === 'failed') return
    let active = true
    const timer = window.setInterval(() => {
      void api.getJob(job.id).then(async (nextJob) => {
        if (!active) return
        setJob(nextJob)
        if ((nextJob.status === 'completed' || nextJob.status === 'failed') && courseId) {
          const refreshes = [refreshMaterials(courseId)]
          if (nextJob.status === 'completed') refreshes.push(refreshGraph(courseId))
          await Promise.all(refreshes)
        }
      }).catch((cause: unknown) => {
        if (active) setError(cause instanceof Error ? cause.message : '任务状态读取失败')
      })
    }, 1000)
    return () => { active = false; window.clearInterval(timer) }
  }, [job, courseId, refreshMaterials, refreshGraph])

  async function createCourse(name: string): Promise<Course> {
    const created = await api.createCourse(name)
    setCourses((current) => [created, ...current.filter((item) => item.id !== created.id)])
    return created
  }

  async function uploadMaterial(file: File, lectureTitle: string, notebookId: string, topicTitle = '', allowDuplicate = false, batchId?: string) {
    if (!courseId) throw new Error('请先选择课程')
    try {
      setBusy(true)
      setError(undefined)
      const result = await api.uploadMaterial(courseId, file, lectureTitle, notebookId, topicTitle, allowDuplicate, undefined, batchId)
      if (currentCourseId.current === courseId) {
        setJob(result.job)
        setSelectedMaterialId(result.material.id)
        await refreshMaterials(courseId)
        setSelectedMaterialId(result.material.id)
      }
      return result
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '资料上传失败'
      setError(message)
      throw cause
    } finally {
      setBusy(false)
    }
  }

  async function retryMaterial(materialId: string) {
    try {
      setError(undefined)
      const nextJob = await api.retryMaterial(materialId)
      setJob(nextJob)
      await refreshMaterials(courseId!)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '资料重试失败')
    }
  }

  async function reparseMaterial(materialId: string) {
    try {
      setError(undefined)
      const nextJob = await api.reparseMaterial(materialId)
      setJob(nextJob)
      await refreshMaterials(courseId!)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '资料重解析失败')
    }
  }

  const workspace = useMemo(() => ({
    courses,
    courseId,
    course,
    conversationCourseId,
    assistantNotebookId,
    selectedAssistantNotebook,
    selectAssistantCourse,
    selectAssistantNotebook,
    coursesLoading,
    courseContentLoading,
    materials,
    selectedMaterialId,
    setSelectedMaterialId,
    pages,
    selectedPageNumber,
    setSelectedPageNumber,
    openMaterialSource,
    graph,
    job,
    conversation,
    busy: busy || conversation.busy,
    documentDirty,
    setDocumentDirty,
    error,
    setError,
    createCourse,
    uploadMaterial,
    retryMaterial,
    reparseMaterial,
    refreshCourses,
    refreshCurrentMaterials: () => courseId ? refreshMaterials(courseId) : Promise.resolve(),
  }), [courses, courseId, conversationCourseId, assistantNotebookId, selectedAssistantNotebook, selectAssistantCourse, selectAssistantNotebook, course, coursesLoading, courseContentLoading, materials, selectedMaterialId, pages, selectedPageNumber, graph, job, conversation, busy, documentDirty, error, createCourse, uploadMaterial, retryMaterial, reparseMaterial, refreshCourses])

  return workspace
}
