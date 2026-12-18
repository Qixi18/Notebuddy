import type { ReactNode, RefObject } from 'react'

import { AssistantComposer } from './AssistantComposer'

/** 欢迎页容器形态：page = 答疑页宽屏（默认）；dock = 悬浮坞窄栏 */
export type WelcomeVariant = 'page' | 'dock'

/**
 * 答疑页「还没有点开任何会话」时的欢迎主界面。
 * 复用 AssistantComposer 的全部能力（学习模式/课件收窄/术语/范围），
 * 只在外层加欢迎文案与四张分类卡，卡片点击把示例问题填进输入框。
 */
export type WelcomeCard = {
  key: string
  tone: 'teal' | 'blue' | 'amber' | 'purple'
  mark: string
  title: string
  description: string
  prompt: string
}

export function AssistantWelcome({
  courseName,
  cards,
  draft,
  onDraftChange,
  onSubmit,
  busy,
  onStop,
  placeholder,
  hint,
  scopeLabel,
  onScopeClick,
  onTermClick,
  onComposerFocus,
  textareaRef,
  materials,
  materialId,
  onMaterialChange,
  learningMode,
  onLearningModeChange,
  permissionMode,
  onPermissionModeChange,
  scopeBar,
  mascot,
  history,
  quickActionsAfter,
  variant = 'page',
  children,
}: {
  courseName: string
  cards: WelcomeCard[]
  draft: string
  onDraftChange: (draft: string) => void
  onSubmit: (text: string) => boolean
  busy: boolean
  onStop: () => void
  placeholder: string
  hint: string
  scopeLabel: string
  onScopeClick: () => void
  onTermClick?: () => void
  onComposerFocus: () => void
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  materials?: Array<{ id: string; lecture_title: string }>
  materialId?: string
  onMaterialChange?: (materialId?: string) => void
  learningMode?: 'direct' | 'guided'
  onLearningModeChange?: (mode: 'direct' | 'guided') => void
  permissionMode?: 'ask' | 'write'
  onPermissionModeChange?: (mode: 'ask' | 'write') => void
  /** 范围选择条，与输入框同属一个容器、紧贴其上方 */
  scopeBar?: ReactNode
  /** 吉祥物插槽，渲染在 hero 标题上方；答疑页不传，悬浮坞传入项目桌宠 */
  mascot?: ReactNode
  /** 历史会话插槽，位于欢迎页最顶部；悬浮坞传入答疑页同款会话列表 */
  history?: ReactNode
  /** 工具条尾部插槽，传给 AssistantComposer；悬浮坞放「复习」入口 */
  quickActionsAfter?: ReactNode
  /** 容器形态，默认 page；dock 下用窄栏布局 */
  variant?: WelcomeVariant
  children?: ReactNode
}) {
  function usePrompt(prompt: string) {
    onDraftChange(prompt)
    textareaRef?.current?.focus()
  }

  return (
    <div className={`assistant-welcome${variant === 'dock' ? ' is-dock' : ''}`}>
      {history && <div className="assistant-welcome-history">{history}</div>}

      <div className="assistant-welcome-hero">
        {mascot && <div className="assistant-welcome-mascot">{mascot}</div>}
        <p className="assistant-welcome-eyebrow">欢迎来到你的学习答疑</p>
        <h2 className="assistant-welcome-title">问我任何关于「{courseName}」的问题</h2>
      </div>

      {children}

      <div className="assistant-welcome-compose-group">
      {scopeBar}
      <div className="assistant-welcome-composer">
        <AssistantComposer
          draft={draft}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
          busy={busy}
          onStop={onStop}
          placeholder={placeholder}
          hint={hint}
          scopeLabel={scopeLabel}
          onScopeClick={onScopeClick}
          onTermClick={onTermClick}
          onComposerFocus={onComposerFocus}
          textareaRef={textareaRef}
          materials={materials}
          materialId={materialId}
          onMaterialChange={onMaterialChange}
          learningMode={learningMode}
          onLearningModeChange={onLearningModeChange}
          permissionMode={permissionMode}
          onPermissionModeChange={onPermissionModeChange}
          compact
          countLabel={`${draft.length} / 10,000`}
          quickActionsAfter={quickActionsAfter}
        />
      </div>
      </div>

      <div className="assistant-welcome-prompts">
        <h3 className="assistant-welcome-prompts-title">按提示开始</h3>
        <div className="assistant-welcome-cards">
          {cards.map((card) => (
            <button
              key={card.key}
              type="button"
              className={`assistant-welcome-card c-${card.tone}`}
              onClick={() => usePrompt(card.prompt)}
              aria-label={card.prompt}
              title={card.prompt}
            >
              <span className="assistant-welcome-card-mark" aria-hidden="true">{card.mark}</span>
              <span className="assistant-welcome-card-title">{card.title}</span>
              <span className="assistant-welcome-card-desc">{card.description}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 默认四张分类卡；有课件与无课件给不同的首卡提问，避免空课程下问出无依据的问题。 */
export function defaultWelcomeCards(hasMaterials: boolean): WelcomeCard[] {
  return hasMaterials
    ? [
      { key: 'concept', tone: 'teal', mark: '概', title: '概念理解', description: '讲清核心定义与要点', prompt: '这门课最重要的三个概念是什么？' },
      { key: 'outline', tone: 'blue', mark: '纲', title: '复习提纲', description: '把课件整理成大纲', prompt: '帮我把这一讲整理成复习提纲。' },
      { key: 'mistake', tone: 'amber', mark: '错', title: '错题复习', description: '重做本课程错题', prompt: '把我在这门课上答错的题整理成一份复习清单。' },
      { key: 'relation', tone: 'purple', mark: '联', title: '知识联系', description: '串起跨课件知识点', prompt: '这些课件里的知识点之间有什么联系？' },
    ]
    : [
      { key: 'roadmap', tone: 'teal', mark: '序', title: '学习顺序', description: '这门课怎么循序渐进', prompt: '这门课可以按什么顺序学？' },
      { key: 'basics', tone: 'blue', mark: '基', title: '前置基础', description: '先掌握哪些基础', prompt: '帮我列出这门课需要先掌握的基础。' },
      { key: 'start', tone: 'amber', mark: '始', title: '开始整理', description: '第一份课件怎么入手', prompt: '我该怎么开始整理第一份课件？' },
      { key: 'mistake', tone: 'purple', mark: '错', title: '错题复习', description: '回顾答错的题', prompt: '帮我回顾一下最近答错的题。' },
    ]
}
