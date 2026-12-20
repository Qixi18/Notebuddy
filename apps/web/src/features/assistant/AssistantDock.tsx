import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom'

import { featurePath, useWorkspace } from '../../components/AppLayout'
import { TeacherCharacter } from '../../components/TeacherCharacter'
import { api } from '../../api'
import type { AgentScope } from '../../api/agent'
import { useNotebookBridge } from '../notebook-editor/NotebookBridge'
import type { AIAction } from '../notebook-editor/NotebookEditor'
import type { Material, NotebookSummary } from '../../types'
import { teacherPersonaMeta } from '../persona/personas'
import { modeLabelsShort } from './answerMeta'
import { AgentSteps } from './AgentSteps'
import { AssistantMessageMarkdown, AssistantMessageSource } from './AssistantMessageContent'
import { KnowledgeProposalCards, NotebookEditSuggestionCards } from './AgentCards'
import { useNotebookEditSuggestions } from './useNotebookEditSuggestions'
import { AssistantWelcome, defaultWelcomeCards } from './AssistantWelcome'
import { AssistantComposer } from './AssistantComposer'
import { ConversationList } from './ConversationList'
import { MistakeBook } from './MistakeBook'
import { ScopePicker, type ScopePick } from './ScopePicker'

import {
  clampDockWidth,
  DOCK_WIDTH_DEFAULT,
  DOCK_WIDTH_SNAP,
  DOCK_WIDTH_STEP,
} from './dockLayout'

type AssistantDockProps = {
  /** 当前宽度，由外壳持有并持久化 */
  width: number
  onWidthChange: (width: number) => void
  onClose: () => void
  /** 拖拽期间通知外壳关掉过渡并禁用选中，避免宽度落后鼠标 */
  onResizeStateChange: (resizing: boolean) => void
  question?: string
  onQuestionUsed?: () => void
  draftCache?: Map<string, string>
  /** 笔记页选区工具条请求的快捷动作；消费后由外壳清空 */
  notebookAction?: AIAction | null
  onNotebookActionConsumed?: () => void
}

/**
 * 悬浮答疑坞。与答疑页共用 useConversation 的同一份会话，
 * 因此这里问过的问题会落库，切到答疑页也能看到完整历史。
 *
 * 抽屉形态与能力参照 notebuddy_myself 的「伴读智能体」悬浮坞：
 *   · 不是浮层遮罩，而是主内容区右侧的挤压式抽屉，展开时正文自动让位；
 *   · 左边缘分界条可拖拽实时调宽（双击复位、拖太窄自动收合、宽度记忆）；
 *   · 上下文感知：说明当前挂在哪门课 / 哪份课件上，范围可手动收窄；
 *   · 检索显性化：回答后附来源清单，可跳回课件；
 *   · Notebook 编辑建议（ADR-0007）：待审建议在本坞展示，采纳经 CAS 写入并回灌编辑器。
 */
export function AssistantDock({ width, onWidthChange, onClose, onResizeStateChange, draftCache, question, onQuestionUsed, notebookAction, onNotebookActionConsumed }: AssistantDockProps) {
  const {
    courseId,
    courses,
    coursesLoading,
    conversationCourseId,
    assistantNotebookId,
    selectedAssistantNotebook,
    selectAssistantCourse,
    selectAssistantNotebook,
    materials: workspaceMaterials,
    openMaterialSource,
    conversation,
  } = useWorkspace()
  const navigate = useNavigate()
  const location = useLocation()
  const [scopeSelection, setScopeSelection] = useState<{ key: string; value: string }>()
  const [mistakesOpen, setMistakesOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [ownMaterials, setOwnMaterials] = useState<{ courseId: string; items: Material[] }>()
  const [notebookList, setNotebookList] = useState<{ courseId: string; items: NotebookSummary[] | null }>()
  const [notebookDocument, setNotebookDocument] = useState<{
    courseId: string; notebookId: string; revision: number | null
  }>()
  const fallbackDrafts = useRef(new Map<string, string>())
  const drafts = draftCache ?? fallbackDrafts.current
  const [, redrawDraft] = useState(0)
  const messagesRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const resizeCleanup = useRef<(() => void) | undefined>(undefined)
  const followsLatest = useRef(true)

  const persona = teacherPersonaMeta()
  const conversationCourse = courses.find((item) => item.id === conversationCourseId)
  const routeNotebookId = matchPath('/courses/:courseId/notebooks/:notebookId', location.pathname)?.params.notebookId
    ?? matchPath('/notebooks/unbound/:notebookId', location.pathname)?.params.notebookId
  const bridge = useNotebookBridge()
  const notebook = bridge && bridge.notebookId === routeNotebookId && bridge.notebookId === assistantNotebookId ? bridge : null
  const isRemoteNotebook = assistantNotebookId && assistantNotebookId !== routeNotebookId
  const remoteDocument = notebookDocument && notebookDocument.courseId === conversationCourseId
    && notebookDocument.notebookId === assistantNotebookId ? notebookDocument : undefined
  const remoteRevision = remoteDocument?.revision
  const notebookTitle = notebook?.title ?? selectedAssistantNotebook?.title
  const hasContext = Boolean(assistantNotebookId || conversationCourse)
  const ownedConversations = (conversation.conversations ?? []).filter((item) => assistantNotebookId
    ? item.notebook_id === assistantNotebookId
    : Boolean(conversationCourseId) && item.course_id === conversationCourseId && item.scope !== 'notebook')
  const activeConversation = ownedConversations.find((item) => item.id === conversation.conversationId)
  const transcriptReady = conversation.ready && (!conversation.conversationId || Boolean(activeConversation))
  const canCompose = transcriptReady && (assistantNotebookId
    ? Boolean(notebook) || typeof remoteRevision === 'number' : Boolean(conversationCourse))
  const draftKey = `${assistantNotebookId ? `notebook:${assistantNotebookId}` : `course:${conversationCourseId ?? ''}`}:${activeConversation?.id ?? ''}`
  const draft = drafts.get(draftKey) ?? ''
  const scopeChoice = scopeSelection?.key === draftKey ? scopeSelection.value : ''
  const permissionMode = conversation.permissionMode

  async function changePermissionMode(next: 'ask' | 'write') {
    await conversation.setPermissionMode(next)
  }

  const usedQuestion=useRef('')
  useEffect(()=>{
    if(!question){usedQuestion.current='';return}
    if(!canCompose||usedQuestion.current===question)return
    usedQuestion.current=question
    setDraft(draft?draft+'\n'+question:question)
    onQuestionUsed?.()
  },[question,canCompose,draftKey,draft,onQuestionUsed])
  function setDraft(value: string) {
    if (value) drafts.set(draftKey, value)
    else drafts.delete(draftKey)
    redrawDraft((current) => current + 1)
  }

  useEffect(() => { closeRef.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => () => resizeCleanup.current?.(), [])

  useEffect(() => {
    if (!conversationCourseId) return
    let active = true
    setNotebookList(undefined)
    void api.listNotebooks(conversationCourseId)
      .then((items) => { if (active) setNotebookList({ courseId: conversationCourseId, items }) })
      .catch(() => { if (active) setNotebookList({ courseId: conversationCourseId, items: null }) })
    return () => { active = false }
  }, [conversationCourseId])
  const courseNotebooks = notebookList?.courseId === conversationCourseId ? notebookList?.items : undefined

  useEffect(() => {
    if (!isRemoteNotebook || !assistantNotebookId || !conversationCourseId) return
    let active = true
    setNotebookDocument(undefined)
    const target = { courseId: conversationCourseId, notebookId: assistantNotebookId }
    void api.getNotebookDocument(target.courseId, target.notebookId)
      .then(({ revision }) => { if (active) setNotebookDocument({ ...target, revision }) })
      .catch(() => { if (active) setNotebookDocument({ ...target, revision: null }) })
    return () => { active = false }
  }, [isRemoteNotebook, assistantNotebookId, conversationCourseId])

  /* Notebook 编辑建议（ADR-0007）：目标 = 当前打开的 Notebook（经 bridge 拿到
     revision/editVersion/isDirty/adoptDocument，采纳后回灌编辑器）。
     未分类 Notebook（courseId 为空）暂不走建议卡：列表与采纳入口依赖课程上下文。 */
  const notebookEditSuggestions = useNotebookEditSuggestions({
    target: notebook && notebook.courseId ? {
      courseId: notebook.courseId,
      notebookId: notebook.notebookId,
      title: notebook.title,
      revision: notebook.revision,
      editVersion: notebook.editVersion,
      isDirty: notebook.isDirty,
      adoptDocument: notebook.adoptDocument,
    } : null,
    agentFinalId: transcriptReady ? conversation.agentRun?.final?.message_id : undefined,
  })

  useEffect(() => {
    if (!notebookAction || !bridge || bridge.notebookId !== routeNotebookId) return
    if (!notebook && bridge.courseId) {
      selectAssistantNotebook({ id: bridge.notebookId, title: bridge.title }, bridge.courseId)
      return
    }
    if (!notebook || !canCompose) return
    const prompts: Record<AIAction, string> = {
      explain: '请解释我在笔记中选中的这段内容，说清它在当前课程里的含义。',
      summarize: '请把我在笔记中选中的这段内容总结成几条要点。',
      expand: '请基于我在笔记中选中的这段内容扩写，补充必要的推导或例子。',
      example: '请针对我在笔记中选中的这段内容生成一道例题，并给出解题思路。',
    }
    setDraft(prompts[notebookAction])
    onNotebookActionConsumed?.()
    inputRef.current?.focus({ preventScroll: true })
  }, [notebookAction, bridge, routeNotebookId, notebook, canCompose, draftKey, selectAssistantNotebook, onNotebookActionConsumed])

  /* 课程页上工作区已经加载了同一门课的资料，直接复用；其余页面（首页、回收站…）自己拉一份，
     否则「限定资料」在那些页面上会是空的 */
  const reusingWorkspaceMaterials = Boolean(conversationCourseId) && conversationCourseId === courseId
  useEffect(() => {
    if (!conversationCourseId || assistantNotebookId || reusingWorkspaceMaterials) return
    let active = true
    void api.listMaterials(conversationCourseId)
      .then((items) => { if (active) setOwnMaterials({ courseId: conversationCourseId, items }) })
      .catch(() => { if (active) setOwnMaterials(undefined) })
    return () => { active = false }
  }, [conversationCourseId, reusingWorkspaceMaterials, assistantNotebookId])
  const scopeMaterials = (reusingWorkspaceMaterials ? workspaceMaterials
    : ownMaterials?.courseId === conversationCourseId ? ownMaterials?.items ?? [] : [])
    .filter((item) => item.course_id === conversationCourseId && !item.deleted_at)

  /* 范围锁定：会话已有真实问答后，后端不再按本轮改 scope（api/v1/agent.py:91 只在首轮落库） */
  const scopeLocked = Boolean(activeConversation) && conversation.hasMessages
  const savedScope = activeConversation?.scope ?? activeConversation?.default_scope
  const persistedScope = scopeLocked
    ? savedScope === 'global' || savedScope === 'note' ? savedScope : 'course'
    : undefined

  /* 笔记拥有自己的会话，课程会话的范围则以服务端已保存的类型为准。 */
  const scope: AgentScope = assistantNotebookId ? 'notebook' : persistedScope
    ?? (scopeChoice === '__global__' ? 'global' : 'course')
  const agentMaterialId = scope === 'course'
    ? scopeMaterials.find((item) => item.id === scopeChoice)?.id
    : undefined
  const notebookJump = assistantNotebookId && conversationCourseId
    ? {
        path: featurePath(conversationCourseId, 'assistant'),
        state: { notebookScope: { id: assistantNotebookId, title: notebookTitle, conversationId: activeConversation?.id } },
      }
    : null

  const messages = transcriptReady ? conversation.messages.filter((message) => message.id !== 'local-greeting') : []
  const agentRun = transcriptReady ? conversation.agentRun : null
  const lastMessage = messages[messages.length - 1]
  const bottomKey = `${draftKey}:${messages.length}:${lastMessage?.content.length ?? 0}:${agentRun?.streamingText.length ?? 0}:${agentRun?.steps.length ?? 0}`

  useEffect(() => { followsLatest.current = true }, [draftKey])

  /* 消息变化后重新定位视口：agent 流式执行期间跟随底部（步骤与正文持续增长），
     其余情况把新回复的开头对齐到顶部（读到的是正文开头） */
  useEffect(() => {
    const node = messagesRef.current
    if (!node || !followsLatest.current) return
    if (agentRun && !agentRun.final) {
      node.scrollTop = node.scrollHeight
      return
    }
    const last = node.lastElementChild as HTMLElement | null
    if (last?.classList.contains('assistant-dock-message-assistant')) {
      node.scrollTop += Math.round(last.getBoundingClientRect().top - node.getBoundingClientRect().top) - 2
    } else {
      node.scrollTop = node.scrollHeight
    }
  }, [bottomKey, agentRun])

  /* 外壳总宽：上限比例要按它算，否则窄窗口下抽屉能把正文挤没。
     拿不到外壳（理论上不会）时退回窗口宽度。 */
  function containerWidth(grip: HTMLElement): number {
    const shell = grip.closest('.app-shell')
    return shell instanceof HTMLElement && shell.clientWidth > 0 ? shell.clientWidth : window.innerWidth
  }

  /* 拖拽用 pointer 事件：鼠标 / 触控 / 触控笔一套手势。
     监听挂在 window 上，指针滑出那条 12px 细线也不会中断拖拽。 */
  function startResize(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault()
    resizeCleanup.current?.()
    const grip = event.currentTarget
    const startX = event.clientX
    const startWidth = width
    /* 原始值单独记一份：clamp 会把宽度托到下限，收合判定必须看用户手上真实的拖动量 */
    let rawWidth = startWidth
    try {
      grip.setPointerCapture?.(event.pointerId)
    } catch {
      /* jsdom 等环境未实现指针捕获，忽略即可，拖拽本身不依赖它 */
    }
    onResizeStateChange(true)

    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return
      rawWidth = startWidth - (moveEvent.clientX - startX) // 往左拖 = 变宽
      onWidthChange(clampDockWidth(rawWidth, containerWidth(grip)))
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleEnd)
      window.removeEventListener('pointercancel', handleEnd)
      resizeCleanup.current = undefined
      onResizeStateChange(false)
    }
    const handleEnd = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerId !== event.pointerId) return
      cleanup()
      if (pointerEvent.type === 'pointercancel') return
      if (rawWidth < DOCK_WIDTH_SNAP) {
        // 拖得太窄：视为「我要关掉它」，宽度记回默认值，下次唤起仍是舒服的尺寸
        onWidthChange(DOCK_WIDTH_DEFAULT)
        onClose()
      }
    }
    resizeCleanup.current = cleanup
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleEnd)
    window.addEventListener('pointercancel', handleEnd)
  }

  function nudgeWidth(event: ReactKeyboardEvent<HTMLDivElement>) {
    const grip = event.currentTarget
    if (event.key === 'ArrowLeft') onWidthChange(clampDockWidth(width + DOCK_WIDTH_STEP, containerWidth(grip)))
    else if (event.key === 'ArrowRight') onWidthChange(clampDockWidth(width - DOCK_WIDTH_STEP, containerWidth(grip)))
    else if (event.key === 'Home') onWidthChange(DOCK_WIDTH_DEFAULT)
    else return
    event.preventDefault()
  }

  /** 真正发起提问：欢迎页与对话态共用，保证 Notebook 上下文、范围与草稿恢复一致。 */
  async function askQuestion(text: string) {
    if (!canCompose || !text || conversation.busy) return false
    followsLatest.current = true
    const notebookContext = notebook ? {
      course_id: notebook.courseId,
      notebook_id: notebook.notebookId,
      revision: notebook.revision,
      title: notebook.title.slice(0, 200),
      selection: notebook.selection?.text.slice(0, 4000),
      excerpt: notebook.excerpt,
    } : assistantNotebookId && conversationCourseId && typeof remoteRevision === 'number' ? {
      course_id: conversationCourseId,
      notebook_id: assistantNotebookId,
      revision: remoteRevision,
      title: notebookTitle?.slice(0, 200),
    } : undefined
    const ok = await conversation.askAgent(text, {
      /* 范围档位与笔记上下文是两件事：范围表达「去哪找」，笔记上下文表达「改哪篇」。
         Notebook 页面固定使用 Notebook 范围，不回退到最近课程。 */
      scope,
      materialId: agentMaterialId,
      notebookContext,
      permissionMode,
    })
    if (!ok && !drafts.has(draftKey)) setDraft(text)
    return ok
  }

  /* AssistantComposer 要求 onSubmit 同步返回是否受理（true 时它自己清空草稿）。
     这里先交给 askQuestion 处理草稿恢复，返回 true 让组件清空，避免两处清草稿打架。 */
  function submitFromWelcome(text: string): boolean {
    if (!canCompose || !text.trim() || conversation.busy) return false
    setDraft('')
    void askQuestion(text.trim())
    return true
  }

  /* 来源卡片只在「抽屉挂靠的课程 == 当前浏览的课程」时可点：
     否则跳过去会带着另一门课的页码，把用户引到错的地方 */
  const sourcesOpenable = !assistantNotebookId && Boolean(courseId) && conversationCourseId === courseId

  /* 空会话（初次进入或点「新建对话」后）显示欢迎页；有真实消息或正在流式回答时留在对话态。
     注意用 hasMessages 而非 messages 长度：messages 恒含 local-greeting，不能代表真实问答。 */
  const showWelcome = hasContext && transcriptReady && !conversation.hasMessages && messages.length === 0 && !agentRun
  const welcomeCourseName = conversationCourse?.name ?? notebookTitle ?? '当前课程'
  const reviewQuickAction = (
    <button type="button" className="workspace-quick-chip is-mode" onClick={() => setMistakesOpen(true)}
      title="错题本 · 本课程答错的题" aria-label="打开错题本">复习</button>
  )
  /* 顶栏总范围选择器：显示当前范围（全局 / 课程 / 笔记），选中后进入对应范围。 */
  const currentScope: ScopePick = assistantNotebookId && conversationCourseId
    ? { kind: 'notebook', courseId: conversationCourseId, notebookId: assistantNotebookId }
    : scope === 'global' ? { kind: 'global' }
    : conversationCourseId ? { kind: 'course', courseId: conversationCourseId }
    : { kind: 'global' }
  /* 选范围一律进入新对话（欢迎页）并把范围设为所选；后端首轮锁 scope，换范围就是换会话。
     已在欢迎页时无需重复新建，只设范围。 */
  function freshKeyForCourse(courseId: string | undefined) { return `course:${courseId ?? ''}:` }
  function handleScopePick(pick: ScopePick) {
    /* 对话态先开新对话回到欢迎页；新建后 activeConversation 清空，draftKey 用无会话 key */
    if (!showWelcome) void conversation.startNewConversation()
    const scopeKey = showWelcome ? draftKey : freshKeyForCourse(pick.kind === 'course' ? pick.courseId : conversationCourseId)

    if (pick.kind === 'global') {
      if (assistantNotebookId) selectAssistantNotebook(undefined)
      setScopeSelection({ key: scopeKey, value: '__global__' })
      return
    }
    if (pick.kind === 'course') {
      if (assistantNotebookId) selectAssistantNotebook(undefined)
      if (pick.courseId !== conversationCourseId) selectAssistantCourse(pick.courseId)
      else setScopeSelection({ key: scopeKey, value: '' })
      return
    }
    /* notebook */
    const course = courses.find((item) => item.id === pick.courseId)
    if (course) {
      if (pick.courseId !== conversationCourseId) selectAssistantCourse(pick.courseId)
      selectAssistantNotebook({ id: pick.notebookId, title: courseNotebooks?.find((n) => n.id === pick.notebookId)?.title ?? '当前笔记' })
    }
  }

  return (
    <aside className="assistant-dock" aria-label="课程学习助手" onKeyDown={(event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }}>
      <div
        className="assistant-dock-grip"
        role="separator"
        aria-orientation="vertical"
        aria-label="拖拽调整答疑坞宽度，双击复位"
        title="拖拽调整宽度 · 双击复位"
        tabIndex={0}
        onPointerDown={startResize}
        onDoubleClick={() => onWidthChange(DOCK_WIDTH_DEFAULT)}
        onKeyDown={nudgeWidth}
      ><i /><i /><i /></div>

      <div className="assistant-dock-topbar">
        <button type="button" className="assistant-dock-tool assistant-dock-tool-new" disabled={conversation.busy}
          onClick={() => { setHistoryOpen(false); void conversation.startNewConversation() }}
          title="新建对话" aria-label="新建对话">＋ 新建</button>
        <button type="button" className={`assistant-dock-tool${historyOpen ? ' is-active' : ''}`}
          onClick={() => setHistoryOpen((open) => !open)} aria-expanded={historyOpen}
          title="历史对话" aria-label="历史对话">历史</button>
        <ScopePicker courses={courses} current={currentScope} notebookTitle={notebookTitle ?? undefined} onPick={handleScopePick} disabled={conversation.busy} />
        <button ref={closeRef} className="assistant-dock-tool assistant-dock-tool-close" type="button" onClick={onClose} aria-label="收起答疑坞" title="收起答疑坞">×</button>
      </div>

      {historyOpen && <div className="assistant-dock-history-panel">
        <ConversationList
          notebookId={assistantNotebookId ?? undefined}
          conversations={ownedConversations}
          conversationId={conversation.conversationId}
          busy={conversation.busy}
          onSelect={(id) => { setHistoryOpen(false); void conversation.selectConversation(id) }}
          onAutoTitle={conversation.autoTitleConversation ? (id) => conversation.autoTitleConversation!(id) : undefined}
          onRename={(id, title) => conversation.renameConversation(id, title)}
          onDelete={(id) => conversation.deleteConversation(id)}
        />
      </div>}

      {!showWelcome && <header className="assistant-dock-heading">
        <span className="assistant-dock-avatar" aria-hidden="true">
          <TeacherCharacter compact status={conversation.busy ? 'thinking' : 'idle'} />
        </span>
        <div><strong>{persona.name} · 伴读桌宠</strong></div>
      </header>}

      {hasContext ? showWelcome ? (
        <AssistantWelcome
          variant="dock"
          courseName={welcomeCourseName}
          cards={defaultWelcomeCards(scopeMaterials.length > 0)}
          draft={draft}
          onDraftChange={setDraft}
          onSubmit={submitFromWelcome}
          busy={conversation.busy}
          onStop={() => conversation.stopAgent?.()}
          placeholder={`问${persona.name}任何关于「${welcomeCourseName}」的问题……`}
          hint="Enter 发送 · Shift+Enter 换行"
          scopeLabel=""
          onScopeClick={() => {}}
          onComposerFocus={() => {}}
          textareaRef={inputRef}
          materials={scope === 'course' && scopeMaterials.length > 0 ? scopeMaterials.map((m) => ({ id: m.id, lecture_title: m.lecture_title })) : undefined}
          materialId={agentMaterialId}
          onMaterialChange={(id) => setScopeSelection({ key: draftKey, value: id ?? '' })}
          permissionMode={permissionMode}
          onPermissionModeChange={changePermissionMode}
          quickActionsAfter={reviewQuickAction}
          mascot={<TeacherCharacter status={conversation.busy ? 'thinking' : 'idle'} />}
        >
          {conversation.error && <p className="assistant-dock-status assistant-dock-status-error" role="status">{conversation.error}</p>}
          {isRemoteNotebook && remoteRevision === null && <p className="assistant-dock-status assistant-dock-status-error" role="status">读取笔记失败，请重新选择笔记。</p>}
          {notebookJump && <Link className="text-button" to={notebookJump.path} state={notebookJump.state}>在完整答疑页打开</Link>}
        </AssistantWelcome>
      ) : (
        <>
          <div className="assistant-dock-messages" role="log" aria-label="答疑消息" ref={messagesRef}
            onScroll={({ currentTarget }) => {
              followsLatest.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 64
            }}>
            {!transcriptReady || (conversation.busy && messages.length === 0 && !agentRun)
              ? <p className="assistant-dock-empty">正在加载对话…</p>
              : messages.length === 0 && !agentRun && <p className="assistant-dock-empty">暂无消息</p>}
            {messages.map((message) => (
              <article className={`assistant-dock-message assistant-dock-message-${message.role}`} key={message.id}>
                <small>{message.role === 'user' ? '你' : persona.name}</small>
                {/* 老师回答走与答疑页同一条 Markdown 管线（remark-math + rehype-katex），
                    否则 ### / ** / 列表会以原始标记直接显示出来；自己的提问保持纯文本 */}
                {message.role === 'assistant'
                  ? <div className="assistant-dock-answer"><AssistantMessageMarkdown content={message.content} /></div>
                  : <p>{message.content}</p>}
                {/* 检索能力显性化：说清这轮是否命中了课件 */}
                {message.role === 'assistant' && message.mode ? <span className="assistant-dock-mode">{modeLabelsShort[message.mode] ?? '课程资料检索'}</span> : null}
                {message.role === 'assistant' && message.sources?.length ? (
                  <div className="assistant-dock-sources">
                    <small>回答依据 · {message.sources.length} 条</small>
                    {message.sources.map((source, sourceIndex) => (
                      <AssistantMessageSource
                        key={`${source.source_ref_id ?? source.url ?? source.material_id}-${sourceIndex}`}
                        source={source}
                        onOpen={sourcesOpenable && source.material_id && source.page_number ? () => {
                          openMaterialSource(source.material_id!, source.page_number ?? undefined)
                          if (courseId) navigate(featurePath(courseId, 'materials'))
                        } : undefined}
                      />
                    ))}
                  </div>
                ) : null}
              </article>
            ))}

            {/* agent 执行中的实时块：步骤时间线 + 流式回答；final 到达后由历史消息接管，不再重复展示。
                被用户中断时保留已收到的正文，但标题改成「已中断」，不再假装还在执行。 */}
            {agentRun && !agentRun.final ? (
              <article className={`assistant-dock-message assistant-dock-message-assistant assistant-dock-live${agentRun.aborted ? ' is-aborted' : ''}`}>
                <small>{agentRun.aborted
                  ? `${persona.name} · 已中断`
                  : agentRun.streamingText
                    ? `${persona.name} · 生成中 · 未核验`
                    : persona.name}</small>
                <AgentSteps steps={agentRun.steps} />
                {agentRun.notice ? <p className="assistant-dock-agent-notice">{agentRun.notice}</p> : null}
                {agentRun.streamingText ? (
                  <div className="assistant-dock-answer assistant-dock-streaming">
                    <AssistantMessageMarkdown content={agentRun.streamingText} />
                    {agentRun.aborted ? null : <span className="assistant-dock-cursor" aria-hidden="true" />}
                  </div>
                ) : null}
              </article>
            ) : null}
            <NotebookEditSuggestionCards
              suggestions={notebookEditSuggestions.suggestions}
              busyId={notebookEditSuggestions.busyId}
              notice={notebookEditSuggestions.notice}
              onReview={notebookEditSuggestions.review}
            />
            {agentRun?.final?.suggestions?.some((item) => item.type === 'knowledge_proposal') ? (
              <KnowledgeProposalCards
                suggestions={agentRun.final.suggestions.filter((item): item is Extract<typeof item, { type: 'knowledge_proposal' }> => item.type === 'knowledge_proposal')}
              />
            ) : null}
          </div>
          <div className="assistant-dock-compose">
            <div className="assistant-dock-composer">
              <AssistantComposer
                draft={draft}
                onDraftChange={setDraft}
                onSubmit={submitFromWelcome}
                busy={conversation.busy}
                onStop={() => conversation.stopAgent?.()}
                placeholder={`问${persona.name}任何关于「${welcomeCourseName}」的问题……`}
                hint="Enter 发送 · Shift+Enter 换行"
                scopeLabel=""
                onScopeClick={() => {}}
                onComposerFocus={() => {}}
                textareaRef={inputRef}
                materials={scope === 'course' && scopeMaterials.length > 0 ? scopeMaterials.map((m) => ({ id: m.id, lecture_title: m.lecture_title })) : undefined}
                materialId={agentMaterialId}
                onMaterialChange={(id) => setScopeSelection({ key: draftKey, value: id ?? '' })}
                permissionMode={permissionMode}
                onPermissionModeChange={changePermissionMode}
                quickActionsAfter={reviewQuickAction}
                compact
                dense
                countLabel={`${draft.length} / 10,000`}
              />
            </div>
            {isRemoteNotebook && remoteRevision === null && <p className="assistant-dock-status assistant-dock-status-error" role="status">读取笔记失败，请重新选择笔记。</p>}
            {(conversationCourseId && !assistantNotebookId) || notebookJump ? (
              <div className="assistant-dock-compose-links">
                {conversationCourseId && !assistantNotebookId && (
                  <Link to={featurePath(conversationCourseId, 'assistant')}>打开完整答疑</Link>
                )}
                {notebookJump && (
                  <Link to={notebookJump.path} state={notebookJump.state}>在完整答疑页打开</Link>
                )}
              </div>
            ) : null}
          </div>

          {conversation.error && <p className="assistant-dock-status assistant-dock-status-error" role="status">{conversation.error}</p>}
        </>
      ) : (
        <div className="assistant-dock-empty">
          <p>{coursesLoading ? '正在加载课程…' : '暂无课程'}</p>
          {!coursesLoading && <Link className="text-button" to="/courses">前往课程</Link>}
        </div>
      )}
      <MistakeBook
        open={mistakesOpen}
        courseId={conversationCourseId ?? courseId ?? undefined}
        courseName={conversationCourse?.name}
        onClose={() => setMistakesOpen(false)}
        onExplain={(prompt) => { setMistakesOpen(false); setDraft(prompt); inputRef.current?.focus() }}
        onRetry={(prompt) => { setMistakesOpen(false); setDraft(prompt); inputRef.current?.focus() }}
      />
    </aside>
  )
}
