import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'

/**
 * 输入区（WorkBuddy 式能力行，v6 用户反馈）：
 * - 输入框工具栏提供学习模式、课件范围和术语查询。
 * - Enter 发送（IME 组合中不触发）、Shift+Enter 换行；回答进行中时发送键变「停止」；
 * - 课件收窄（P3）仅「整门课程」档由页面传入 materials 时显示——消息级参数，
 *   收窄不写会话 scope、不触发锁定，切档/切会话由页面负责复位。
 */
export function AssistantComposer({ draft, onDraftChange, onSubmit, busy, onStop, placeholder, hint, scopeLabel, onScopeClick, onTermClick, onComposerFocus, textareaRef, materials, materialId, onMaterialChange, learningMode, onLearningModeChange, permissionMode, onPermissionModeChange, compact = false, dense = false, countLabel, quickActionsAfter }: {
  draft: string
  onDraftChange: (draft: string) => void
  /** 返回 false 表示未发出（ busy / 空文本），调用方不清空草稿 */
  onSubmit: (text: string) => boolean
  busy: boolean
  /** 中断正在进行的回答；不传则不显示停止入口 */
  onStop?: () => void
  placeholder: string
  hint: string
  scopeLabel?: string
  onScopeClick?: () => void
  onTermClick?: () => void
  onComposerFocus: () => void
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  /** 当前课程可选课件；不传（非 course 档 / 无课件）就不显示收窄控件 */
  materials?: Array<{ id: string; lecture_title: string }>
  /** 已选中的收窄课件；undefined = 全部课件 */
  materialId?: string
  onMaterialChange?: (materialId?: string) => void
  /** 学习模式（P9）：direct=直接答 / guided=引导式；chip 点击切换 */
  learningMode?: 'direct' | 'guided'
  onLearningModeChange?: (mode: 'direct' | 'guided') => void
  /** ask/write 权限：write 允许 Agent 提出待审笔记修改建议；仅传入时显示切换 chip */
  permissionMode?: 'ask' | 'write'
  onPermissionModeChange?: (mode: 'ask' | 'write') => void
  /** compact = 欢迎页紧凑布局：工具条与发送同一行，range/scope 由外层课程条承担 */
  compact?: boolean
  /** 紧凑布局下显示在工具条右侧的字数，如 "0 / 10,000" */
  countLabel?: string
  /** dense = 对话底栏：在 compact 基础上进一步压缩上下高度 */
  dense?: boolean
  /** 工具条尾部插槽，位于术语按钮之后；坞里放「复习」入口 */
  quickActionsAfter?: ReactNode
}) {
  const [materialMenuOpen, setMaterialMenuOpen] = useState(false)
  const materialRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!materialMenuOpen) return
    function onDocClick(event: MouseEvent) {
      if (materialRef.current && !materialRef.current.contains(event.target as Node)) setMaterialMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [materialMenuOpen])

  function submit() {
    const text = draft.trim()
    if (!text || busy) return
    if (onSubmit(text)) onDraftChange('')
  }

  function handleSubmit(event: KeyboardEvent<HTMLTextAreaElement> | { preventDefault: () => void }) {
    event.preventDefault()
    submit()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    /* 回答进行中：Esc 直接中断，不用去点按钮 */
    if (event.key === 'Escape') {
      if (!busy || !onStop) return
      event.preventDefault()
      onStop()
      return
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    /* 中文输入法选词的 Enter 不发送 */
    if (event.nativeEvent.isComposing) return
    event.preventDefault()
    submit()
  }

  const pickedMaterial = materials?.find((item) => item.id === materialId)
  const showMaterialPicker = Boolean(materials?.length && onMaterialChange)
  const hasQuickActions = Boolean(onLearningModeChange || onPermissionModeChange || showMaterialPicker || onTermClick || quickActionsAfter)

  return (
    <form
      className={`workspace-composer${compact ? ' is-compact' : ''}${dense ? ' is-dense' : ''}`}
      onSubmit={handleSubmit}
    >
      {hasQuickActions && (
      <div className="workspace-quick-actions">
          {onLearningModeChange && (
            <button
              type="button"
              className={`workspace-quick-chip is-mode${learningMode === 'guided' ? ' is-active' : ''}`}
              onClick={() => onLearningModeChange(learningMode === 'guided' ? 'direct' : 'guided')}
              title={learningMode === 'guided'
                ? '引导模式已开：AI 会先诊断卡点、分步给提示；点击切回直接答'
                : '切换到引导模式：AI 先诊断卡点、分步给提示，不直接给答案'}
              aria-pressed={learningMode === 'guided'}
            >
              {learningMode === 'guided' ? '引导我' : '直接答'}
            </button>
          )}
          {onPermissionModeChange && (
            <button
              type="button"
              className={`workspace-quick-chip is-mode${permissionMode === 'write' ? ' is-writing' : ''}`}
              onClick={() => onPermissionModeChange(permissionMode === 'write' ? 'ask' : 'write')}
              title={permissionMode === 'write'
                ? '写入模式已开：AI 可提出笔记修改建议，需你逐块审核后才会写入正文；点击切回只问答'
                : '切换到写入模式：AI 可提出笔记修改建议（需审核）；默认只问答'}
              aria-pressed={permissionMode === 'write'}
            >
              {permissionMode === 'write' ? 'Write · 可改笔记' : 'Ask · 只问答'}
            </button>
          )}
          {showMaterialPicker && (
            <div className="workspace-material-wrap" ref={materialRef}>
              <button
                type="button"
                className={`workspace-quick-chip is-mode${materialId ? ' is-active' : ''}`}
                onClick={() => setMaterialMenuOpen((open) => !open)}
                title="只检索某一讲课件（仅影响本轮回答，不改变范围）"
                aria-haspopup="true"
                aria-expanded={materialMenuOpen}
              >
                课件 · <span className="workspace-material-label">{pickedMaterial ? pickedMaterial.lecture_title : '全部'}</span>
              </button>
              {materialMenuOpen && (
                <div className="workspace-material-menu" role="menu" aria-label="选择收窄课件">
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!materialId}
                    className={`workspace-scope-option${materialId ? '' : ' is-active'}`}
                    onClick={() => { onMaterialChange?.(undefined); setMaterialMenuOpen(false) }}
                  >全部课件</button>
                  {materials!.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={materialId === item.id}
                      className={`workspace-scope-option${materialId === item.id ? ' is-active' : ''}`}
                      title={item.lecture_title}
                      onClick={() => { onMaterialChange?.(item.id); setMaterialMenuOpen(false) }}
                    >{item.lecture_title}</button>
                  ))}
                </div>
              )}
            </div>
          )}
          {onTermClick && (
            <button type="button" className="workspace-quick-chip is-mode" onClick={onTermClick} title="解释一个术语的课件出处">术语</button>
          )}
          {quickActionsAfter}
      </div>
      )}
      <textarea
        ref={textareaRef}
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={onComposerFocus}
        placeholder={placeholder}
        rows={2}
        aria-label="课程问题"
      />
      <div className="workspace-composer-foot">
        {!compact && scopeLabel && onScopeClick && (
          <button type="button" className="workspace-composer-tool" onClick={onScopeClick} title="修改提问范围">
            {scopeLabel}
          </button>
        )}
        <span className="workspace-composer-hint">{hint}</span>
        {compact && countLabel && <span className="workspace-composer-count">{countLabel}</span>}
        {busy && onStop ? (
          <button className={`primary-button workspace-composer-stop${compact ? ' is-round' : ''}`} type="button" onClick={onStop}>
            <span aria-hidden="true">■</span>{compact && <span className="workspace-sr-only">停止</span>}
            {!compact && '停止'}
          </button>
        ) : (
          <button className={`primary-button${compact ? ' is-round' : ''}`} type="submit" disabled={!draft.trim() || busy} title={compact ? '发送' : undefined}>
            <span aria-hidden="true">↑</span>{compact && <span className="workspace-sr-only">发送</span>}
            {!compact && '发送'}
          </button>
        )}
      </div>
    </form>
  )
}
