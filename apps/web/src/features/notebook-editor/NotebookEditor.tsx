import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState,
  type ChangeEvent, type FormEvent,
} from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { NodeSelection } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { JSONContent } from '@tiptap/core'
import { DragHandle } from '@tiptap/extension-drag-handle-react'
import { filterSlashCommands, type SlashCommand, type SlashContext } from './slashCommands'
import { SlashCommandMenu } from './SlashCommandMenu'
import { buildExtensions } from './extensions'
import { MathEditorDialog } from './MathEditorDialog'
import { readRevisionSelection } from './revisionSelection'
import { useNotebookBlockDrag } from './useNotebookBlockDrag'
import { IconCallout, IconExample, IconMath, IconPlus, IconTable } from '../notebook-workspace/NotebookIcons'
import './NotebookMath.css'
import { markdownToNodes, newBlockId, type DocNode } from './document'

export type AIAction = 'explain' | 'summarize' | 'expand' | 'example'

export type SelectionAnchor = { from: number; to: number; text: string }

export type NotebookEditorHandle = {
  editor: Editor | null
  getContent: () => DocNode
  replaceContent: (doc: DocNode) => void
  focusBlock: (blockId: string, alignment?: 'top', highlight?: boolean) => void
  getSelection: () => SelectionAnchor | null
  getCurrentBlockId: () => string | undefined
  insertMarkdown: (text: string, position?: number) => void
  replaceRange: (text: string, from: number, to: number) => boolean
  undo: () => void
  redo: () => void
  focus: () => void
}

type SlashState = {
  query: string
  from: number
  to: number
  left: number
  top: number
  index: number
}

type BlockMenuState = { pos: number; size: number; left: number; top: number }
type MathTarget = { block: boolean; latex: string; pos: number; editing: boolean; doc: ProseMirrorNode }

function isMathNode(node: ProseMirrorNode) {
  return node.type.name === 'inlineMath' || node.type.name === 'blockMath'
}

function popupPosition(anchor: { left: number; top: number; bottom: number }, width: number, height: number) {
  const gap = 8
  const viewportWidth = document.documentElement.clientWidth || window.innerWidth
  const bottom = window.innerHeight - 12
  const below = anchor.bottom + gap
  const top = below + height <= bottom ? below : Math.max(12, anchor.top - gap - height)
  return { top: Math.min(top, Math.max(12, bottom - height)), left: Math.max(12, Math.min(anchor.left, viewportWidth - width - 12)) }
}

function slashPosition(anchor: { left: number; top: number; bottom: number }, count: number) {
  const height = Math.min(420, window.innerHeight * .6, 44 + Math.max(1, count) * 48)
  return popupPosition(anchor, Math.min(324, window.innerWidth - 24), height)
}

export const NotebookEditor = forwardRef<NotebookEditorHandle, {
  initialContent: DocNode
  editable?: boolean
  onChange: (doc: DocNode) => void
  onSelectionChange?: (selection: SelectionAnchor | null) => void
  onRequestAI?: (action: AIAction, text: string) => void
  onRequestRevision?: () => void
  onViewBlockSources?: (blockId: string) => void
  onUploadImage: (file: File) => Promise<{ src: string; attachmentId?: string; assetId?: string } | null>
  onSaveShortcut?: () => void
  onReady?: (editor: Editor) => void
}>(function NotebookEditor({
  initialContent, editable = true, onChange, onSelectionChange, onRequestAI,
  onUploadImage, onSaveShortcut, onReady, onRequestRevision, onViewBlockSources,
}, ref) {
  const callbacks = useRef({ onChange, onSelectionChange, onRequestAI, onSaveShortcut, onReady, onUploadImage })
  callbacks.current = { onChange, onSelectionChange, onRequestAI, onSaveShortcut, onReady, onUploadImage }

  const [slash, setSlash] = useState<SlashState | null>(null)
  const slashRef = useRef<SlashState | null>(null)
  slashRef.current = slash
  const items = slash ? filterSlashCommands(slash.query) : []
  const itemsRef = useRef<SlashCommand[]>(items)
  itemsRef.current = items

  const [blockMenu, setBlockMenu] = useState<BlockMenuState | null>(null)
  const [activeNode, setActiveNode] = useState<{ pos: number; size: number } | null>(null)
  const [tableActive, setTableActive] = useState(false)
  const [math, setMath] = useState<MathTarget | null>(null)
  const [linkDialog, setLinkDialog] = useState<{ value: string; error?: string } | null>(null)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiMenuPlacement, setAiMenuPlacement] = useState({ above: false, alignStart: false })
  const [imageInsertError, setImageInsertError] = useState<string>()
  const [selectionTick, setSelectionTick] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const insertTrigger = useRef<HTMLButtonElement>(null)
  const pendingImage = useRef<{ from: number; doc: Editor['state']['doc'] } | null>(null)
  const [extensions] = useState(buildExtensions)
  const blockDrag = useNotebookBlockDrag()

  const editor = useEditor({
    extensions,
    content: initialContent as JSONContent,
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: 'nb-prosemirror',
        spellcheck: 'true',
        'aria-label': '笔记正文编辑器',
      },
      handleDoubleClickOn: (_view, _pos, node, nodePos, _event, direct) => {
        const instance = editorRef.current
        if (!direct || !instance?.isEditable || !isMathNode(node)) return false
        openMathEditor(instance, node, nodePos)
        return true
      },
      handleKeyDown: (_view, event) => {
        if (event.isComposing || event.keyCode === 229) return false
        if (event.key === 'Escape') setAiOpen(false)
        const current = slashRef.current
        if (current) {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const length = itemsRef.current.length
            if (!length) return true
            const delta = event.key === 'ArrowDown' ? 1 : -1
            setSlash((state) => state ? { ...state, index: (state.index + delta + length) % length } : state)
            return true
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            const command = itemsRef.current[current.index]
            if (!command) { closeSlash(); return false }
            event.preventDefault()
            runSlashRef.current(command)
            return true
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            closeSlash()
            return true
          }
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault()
          callbacks.current.onSaveShortcut?.()
          return true
        }
        return false
      },
    },
    onUpdate: ({ editor: instance, transaction }) => {
      // Focus and selection can make Tiptap append its trailing paragraph.
      // Save only when the originating action edited the document.
      if (transaction.docChanged) callbacks.current.onChange(instance.getJSON() as DocNode)
      updateSlash(instance)
    },
    onSelectionUpdate: ({ editor: instance }) => {
      updateSlash(instance)
      setTableActive(instance.isActive('table'))
      setAiOpen(false)
      const { from, to, empty } = instance.state.selection
      if (empty) callbacks.current.onSelectionChange?.(null)
      else callbacks.current.onSelectionChange?.({
        from, to, text: instance.state.doc.textBetween(from, to, '\n'),
      })
      setSelectionTick((value) => value + 1)
    },
  })

  const editorRef = useRef<Editor | null>(editor)
  editorRef.current = editor

  useEffect(() => {
    if (editor) callbacks.current.onReady?.(editor)
  }, [editor])

  useEffect(() => {
    if (!editor) return
    editor.setEditable(editable, false)
  }, [editable, editor])

  useEffect(() => {
    if (!editor || (!slash && !blockMenu)) return
    const dismiss = (event: Event) => {
      const target = event.target
      if (event.type === 'pointerdown' && target instanceof Element && target.closest('.nb-slash-menu, .nb-insert-trigger, .nb-block-menu, .nb-drag-handle')) return
      setSlash(null)
      setBlockMenu(null)
    }
    const canvas = editor.view.dom.closest('.notebook-document-canvas')
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      const current = slashRef.current
      if (current && current.from === current.to) insertTrigger.current?.focus({ preventScroll: true })
      dismiss(event)
    }
    canvas?.addEventListener('scroll', dismiss)
    window.addEventListener('resize', dismiss)
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', dismissOnEscape)
    return () => {
      canvas?.removeEventListener('scroll', dismiss)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', dismissOnEscape)
    }
  }, [editor, Boolean(slash || blockMenu)])

  function closeSlash() {
    setSlash(null)
  }

  function updateSlash(instance: Editor) {
    if (!instance.isEditable) { closeSlash(); return }
    const { from, to, empty, $from } = instance.state.selection
    if (!empty) { closeSlash(); return }
    if ($from.parent.type.name !== 'paragraph') { closeSlash(); return }
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\0')
    const match = /(?:^|\s)\/([^\s/]*)$/.exec(before)
    if (!match) { closeSlash(); return }
    const query = match[1]
    const start = from - query.length - 1
    const coords = instance.view.coordsAtPos(start)
    const commands = filterSlashCommands(query)
    setSlash((state) => ({
      query,
      from: start,
      to,
      ...slashPosition(coords, commands.length),
      index: state && state.query === query ? Math.min(state.index, Math.max(0, commands.length - 1)) : 0,
    }))
  }

  const runSlash = useCallback((command: SlashCommand) => {
    const instance = editorRef.current
    const state = slashRef.current
    if (!instance || !state) return
    closeSlash()
    if (state.from !== state.to) instance.commands.deleteRange({ from: state.from, to: state.to })
    const context: SlashContext = {
      pickImage: () => {
        pendingImage.current = { from: instance.state.selection.from, doc: instance.state.doc }
        setImageInsertError(undefined)
        fileInput.current?.click()
      },
      insertMath: (block) => setMath({
        block, latex: '', editing: false, pos: instance.state.selection.from, doc: instance.state.doc,
      }),
      insertTable: () => { instance.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    }
    command.run(instance, context)
  }, [])
  const runSlashRef = useRef(runSlash)
  runSlashRef.current = runSlash

  async function handleImageFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !editorRef.current) return
    const targetEditor = editorRef.current
    const anchor = pendingImage.current ?? { from: targetEditor.state.selection.from, doc: targetEditor.state.doc }
    pendingImage.current = null
    const uploaded = await callbacks.current.onUploadImage(file)
    if (!uploaded) return
    if (editorRef.current !== targetEditor || targetEditor.state.doc !== anchor.doc) {
      setImageInsertError('上传期间正文发生了变化，图片未自动插入。请重新选择插入位置后再试。')
      return
    }
    const chain = targetEditor.chain().focus().setTextSelection(anchor.from)
    chain.insertImage({ src: uploaded.src, attachmentId: uploaded.attachmentId, assetId: uploaded.assetId, alt: file.name }).run()
  }

  function openMathEditor(instance: Editor, node: ProseMirrorNode, pos: number) {
    setMath({ block: node.type.name === 'blockMath', latex: String(node.attrs.latex ?? ''), pos, editing: true, doc: instance.state.doc })
  }

  function closeMath() {
    setMath(null)
    requestAnimationFrame(() => { if (editorRef.current?.isEditable) editorRef.current.commands.focus() })
  }

  function confirmMath(latex: string) {
    const instance = editorRef.current
    if (!math || !instance?.isEditable || instance.state.doc !== math.doc) return false
    const options = { latex, pos: math.pos }
    const changed = math.editing
      ? math.block ? instance.commands.updateBlockMath(options) : instance.commands.updateInlineMath(options)
      : math.block ? instance.commands.insertBlockMath(options) : instance.commands.insertInlineMath(options)
    if (changed) closeMath()
    return changed
  }

  function setLink() {
    const instance = editorRef.current
    if (!instance) return
    const previous = String(instance.getAttributes('link').href ?? '')
    setLinkDialog({ value: previous })
  }

  function submitLink(event: FormEvent) {
    event.preventDefault()
    const instance = editorRef.current
    if (!instance || !linkDialog) return
    const trimmed = linkDialog.value.trim()
    if (!trimmed) {
      instance.chain().focus().extendMarkRange('link').unsetLink().run()
      setLinkDialog(null)
      return
    }
    if (!/^(https?:\/\/|mailto:)/i.test(trimmed)) {
      setLinkDialog({ ...linkDialog, error: '只支持 http://、https:// 或 mailto: 开头的链接。' })
      return
    }
    instance.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run()
    setLinkDialog(null)
  }

  function askAI(action: AIAction) {
    const instance = editorRef.current
    if (!instance) return
    const { from, to } = instance.state.selection
    const text = instance.state.doc.textBetween(from, to, '\n')
    if (!text.trim()) return
    setAiOpen(false)
    callbacks.current.onRequestAI?.(action, text)
  }

  useImperativeHandle(ref, () => ({
    editor,
    getContent: () => (editor?.getJSON() as DocNode) ?? { type: 'doc', content: [] },
    replaceContent: (doc: DocNode) => {
      editor?.commands.setContent(doc as JSONContent, { emitUpdate: false })
    },
    focusBlock: (blockId: string, alignment?: 'top', highlight?: boolean) => {
      if (!editor) return
      let target: number | null = null
      editor.state.doc.forEach((node, offset) => {
        if (target === null && node.attrs.blockId === blockId) {
          target = offset + 1
        }
      })
      if (target === null) return
      const position = Math.min(target, editor.state.doc.content.size)
      const block = editor.view.nodeDOM(position - 1)
      if (highlight && block instanceof HTMLElement) {
        block.classList.remove('nb-block-pulse')
        void block.offsetWidth
        block.classList.add('nb-block-pulse')
        window.setTimeout(() => block.classList.remove('nb-block-pulse'), 2400)
      }
      const canvas = editor.view.dom.closest<HTMLElement>('.notebook-document-canvas')
      if (alignment !== 'top' || !(block instanceof HTMLElement) || !canvas) {
        editor.chain().focus().setTextSelection(position).scrollIntoView().run()
        return
      }
      editor.commands.setTextSelection(position)
      editor.view.focus()
      if (!canvas.clientHeight) return
      const gap = 16
      const isPageScroll = window.matchMedia('(max-width: 760px)').matches
      const host = isPageScroll ? document.scrollingElement : canvas
      if (!host) return
      const viewportTop = isPageScroll
        ? canvas.closest('.notebook-document-page')?.querySelector('.notebook-document-topbar')?.getBoundingClientRect().height ?? 0
        : canvas.getBoundingClientRect().top
      const destination = host.scrollTop + block.getBoundingClientRect().top - viewportTop - gap
      // A heading near the end needs enough space below it to reach the top.
      const missingSpace = destination - (host.scrollHeight - host.clientHeight)
      if (missingSpace > 0) {
        const previous = Number.parseFloat(canvas.style.getPropertyValue('--notebook-jump-space')) || 0
        canvas.style.setProperty('--notebook-jump-space', `${Math.ceil(previous + missingSpace)}px`)
      }
      host.scrollTop = Math.max(0, destination)
    },
    getSelection: () => {
      if (!editor) return null
      const { from, to, empty } = editor.state.selection
      if (empty) return null
      return { from, to, text: editor.state.doc.textBetween(from, to, '\n') }
    },
    getCurrentBlockId: () => {
      if (!editor) return
      const { $from } = editor.state.selection
      const node = $from.depth > 0 ? $from.node(1) : $from.nodeAfter
      const blockId: unknown = node?.attrs.blockId
      return typeof blockId === 'string' ? blockId : undefined
    },
    insertMarkdown: (text: string, position?: number) => {
      if (!editor || !text.trim()) return
      const nodes = markdownToNodes(text).map((node) => node.attrs?.blockId ? node : { ...node, attrs: { ...(node.attrs ?? {}), blockId: newBlockId(node.type) } })
      const at = position ?? editor.state.selection.to
      editor.chain().focus().insertContentAt(at, nodes as JSONContent[]).run()
    },
    replaceRange: (text: string, from: number, to: number) => {
      if (!editor) return false
      const current = editor.state.doc.textBetween(from, to, '\n')
      if (!current.trim()) return false
      const nodes = markdownToNodes(text)
      editor.chain().focus().insertContentAt({ from, to }, nodes as JSONContent[]).run()
      return true
    },
    undo: () => { editorRef.current?.chain().focus().undo().run() },
    redo: () => { editorRef.current?.chain().focus().redo().run() },
    focus: () => { editorRef.current?.commands.focus() },
  }), [editor])

  if (!editor) {
    return <div className="nb-editor-loading" role="status">正在准备编辑器…</div>
  }

  const { from, to, empty } = editor.state.selection
  const selectionText = empty ? '' : editor.state.doc.textBetween(from, to, '\n')
  const selectedNode = editor.state.selection instanceof NodeSelection ? editor.state.selection.node : null
  const selectedMath = selectedNode && isMathNode(selectedNode) ? selectedNode : null
  const selectedImage = selectedNode?.type.name === 'image'
  const canRevise = Boolean(onRequestRevision && !empty && (selectionText.trim() || selectedMath)
    && readRevisionSelection(editor))
  const blockMenuNode = blockMenu ? editor.state.doc.nodeAt(blockMenu.pos) : null
  const blockMenuText = blockMenuNode?.isTextblock && blockMenuNode.type.name !== 'codeBlock'
  const editorCanvas = editor.view.dom.closest<HTMLElement>('.notebook-document-canvas') ?? undefined

  return <div className={`nb-editor${editable ? '' : ' is-readonly'}`} data-tick={selectionTick}>
    <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(event) => void handleImageFile(event)} aria-label="上传笔记图片" />

    {editable && <BubbleMenu
      editor={editor}
      options={{
        offset: 8,
        flip: { padding: 12 },
        shift: { padding: 12 },
        scrollTarget: editorCanvas,
        onHide: () => setAiOpen(false),
      }}
      shouldShow={({ state, view, from, to }) => {
        if (!editor.isEditable || state.selection.empty || editor.isActive('codeBlock')) return false
        if (!view.hasFocus() && !document.activeElement?.closest('.nb-selection-menu')) return false
        return state.selection instanceof NodeSelection
          ? isMathNode(state.selection.node) || state.selection.node.type.name === 'image'
          : Boolean(state.doc.textBetween(from, to, '\n').trim())
      }}
      className="nb-selection-menu"
      role="toolbar"
      aria-label="选区操作"
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setAiOpen(false)
          editor.commands.focus()
        }
      }}
    >
      {selectedMath && <button type="button" className="nb-selection-labeled"
        onClick={() => openMathEditor(editor, selectedMath, from)}>编辑公式</button>}
      {!selectedNode && <><div className="nb-selection-group">
      <button type="button" className={editor.isActive('bold') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="加粗" title="加粗（Ctrl+B）"><strong>B</strong></button>
      <button type="button" className={editor.isActive('italic') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="斜体" title="斜体（Ctrl+I）"><em>I</em></button>
      <button type="button" className={editor.isActive('underline') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleUnderline().run()} aria-label="下划线" title="下划线（Ctrl+U）"><u>U</u></button>
      <button type="button" className={editor.isActive('highlight') ? 'is-active' : ''} aria-pressed={editor.isActive('highlight')}
        onClick={() => editor.chain().focus().toggleMark('highlight').run()} aria-label="高亮" title="高亮或取消高亮"><mark>荧</mark></button>
      <button type="button" className={editor.isActive('strike') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleStrike().run()} aria-label="删除线" title="删除线"><s>S</s></button>
      <button type="button" className={editor.isActive('code') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleCode().run()} aria-label="行内代码" title="行内代码">‹›</button>
      <button type="button" className={editor.isActive('link') ? 'is-active' : ''} onClick={setLink} aria-label="链接" title="链接">↗</button>
      </div><div className="nb-selection-group">
      <button type="button" className={editor.isActive('heading', { level: 1 }) ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} aria-label="一级标题" title="一级标题">H1</button>
      <button type="button" className={editor.isActive('heading', { level: 2 }) ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} aria-label="二级标题" title="二级标题">H2</button>
      <button type="button" className={editor.isActive('blockquote') ? 'is-active' : ''} onClick={() => editor.chain().focus().toggleBlockquote().run()} aria-label="引用" title="引用">❝</button>
      </div></>}
      {selectedImage && <div className="nb-selection-group">
        <button type="button" onClick={() => {
          const width = Number(editor.getAttributes('image').width) || 100
          editor.chain().focus().updateAttributes('image', { width: Math.max(25, width - 10) }).run()
        }} aria-label="缩小图片" title="缩小图片">−</button>
        <span className="nb-image-size" aria-live="polite">{Number(editor.getAttributes('image').width) || 100}%</span>
        <button type="button" onClick={() => {
          const width = Number(editor.getAttributes('image').width) || 100
          editor.chain().focus().updateAttributes('image', { width: Math.min(150, width + 10) }).run()
        }} aria-label="放大图片" title="放大图片">＋</button>
        <button type="button" onClick={() => editor.chain().focus().updateAttributes('image', { width: 100 }).run()} aria-label="恢复图片原始宽度" title="恢复宽度">100%</button>
      </div>}
      {(canRevise || (onRequestAI && selectionText.trim())) && <div className="nb-ai-menu-wrap">
        <button type="button" className="nb-ai-trigger" onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect()
          const roomBelow = window.innerHeight - bounds.bottom
          setAiMenuPlacement({
            above: roomBelow < 208 && bounds.top > roomBelow,
            alignStart: bounds.right < 156,
          })
          setAiOpen((value) => !value)
        }}
          aria-expanded={aiOpen} aria-controls={aiOpen ? 'nb-selection-ai-options' : undefined} aria-label="选区 AI 操作">✦ AI</button>
        {aiOpen && <div className={`nb-ai-menu${aiMenuPlacement.above ? ' is-above' : ''}${aiMenuPlacement.alignStart ? ' is-start' : ''}`}
          id="nb-selection-ai-options" role="group" aria-label="选区 AI 操作">
          {canRevise && <button type="button" onClick={() => { setAiOpen(false); onRequestRevision?.() }}>修订选区</button>}
          {onRequestAI && selectionText.trim() && <>
            <button type="button" onClick={() => askAI('explain')}>解释这段内容</button>
            <button type="button" onClick={() => askAI('summarize')}>总结要点</button>
            <button type="button" onClick={() => askAI('expand')}>扩写内容</button>
            <button type="button" onClick={() => askAI('example')}>生成例题</button>
          </>}
        </div>}
      </div>}
    </BubbleMenu>}

    {editable && <div className="nb-edit-entry" role="toolbar" aria-label="快捷插入工具栏">
      <div className="nb-quick-insert-group">
        <button type="button" className={editor.isActive('heading', { level: 1 }) ? 'is-active' : ''}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} title="一级标题">H1</button>
        <button type="button" className={editor.isActive('heading', { level: 2 }) ? 'is-active' : ''}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} title="二级标题">H2</button>
        <button type="button" onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().setCallout({ tone: 'tip', title: '重点提示' }).run()} title="插入重点卡片"><IconCallout /><span>重点</span></button>
        <button type="button" onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().setExample({ title: '例题' }).run()} title="插入例题块"><IconExample /><span>例题</span></button>
        <button type="button" onMouseDown={(event) => event.preventDefault()}
          onClick={() => setMath({ block: true, latex: '', editing: false, pos: editor.state.selection.from, doc: editor.state.doc })} title="插入公式块"><IconMath /><span>公式</span></button>
        <button type="button" onMouseDown={(event) => event.preventDefault()}
          onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} title="插入 3×3 表格"><IconTable /><span>表格</span></button>
      </div>
      <button ref={insertTrigger} className="nb-insert-trigger" type="button" aria-expanded={Boolean(slash && slash.from === slash.to)}
        aria-haspopup="listbox" aria-label="插入内容" title="插入内容，也可在正文输入 /"
        onMouseDown={(event) => event.preventDefault()} onClick={(event) => {
          if (slash && slash.from === slash.to) { closeSlash(); return }
          setBlockMenu(null)
          const pos = editor.state.selection.from
          setSlash({ query: '', from: pos, to: pos, index: 0, ...slashPosition(event.currentTarget.getBoundingClientRect(), filterSlashCommands('').length) })
        }}><IconPlus /><span>插入内容</span></button>
    </div>}

    {editable && <DragHandle
      editor={editor}
      className="nb-drag-handle"
      onElementDragStart={(event) => event.preventDefault()}
      onNodeChange={({ pos, node }) => setActiveNode(node ? { pos, size: node.nodeSize } : null)}
    >
      <button
        type="button"
        className="nb-block-plus"
        aria-label="打开内容块菜单"
        title="插入、复制、删除或移动内容块"
        onClick={(event) => {
          if (!activeNode) return
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
          closeSlash()
          setBlockMenu({ ...activeNode, ...popupPosition({ left: rect.right + 8, top: rect.top, bottom: rect.bottom }, 178, 346) })
        }}
      >＋</button>
      <span className={`nb-block-grip${blockDrag.dragging ? ' is-dragging' : ''}`} aria-hidden="true" title="拖动调整内容块顺序"
        onPointerDown={(event) => {
          if (!activeNode) return
          setBlockMenu(null)
          closeSlash()
          blockDrag.start(event, editor, activeNode.pos)
        }}
        onPointerMove={blockDrag.move} onPointerUp={(event) => blockDrag.finish(event, true)}
        onPointerCancel={(event) => blockDrag.finish(event, false)} onLostPointerCapture={(event) => blockDrag.finish(event, false)}>⠿</span>
    </DragHandle>}
    {blockDrag.line && <div className="nb-block-drop-line" aria-hidden="true"
      style={{ left: blockDrag.line.left, top: blockDrag.line.top, width: blockDrag.line.width }} />}

    {blockMenu && <div className="nb-block-menu" style={{ left: blockMenu.left, top: blockMenu.top }} role="menu" aria-label="内容块操作">
      {onViewBlockSources && typeof blockMenuNode?.attrs?.blockId === 'string' && (
        <>
          <button type="button" role="menuitem" onClick={() => {
            onViewBlockSources(String(blockMenuNode.attrs.blockId))
            setBlockMenu(null)
          }}>查看此段来源</button>
          <button type="button" role="menuitem" onClick={() => {
            const bid = String(blockMenuNode.attrs.blockId)
            editor.chain().focus().toggleBlockLock(bid).run()
            setBlockMenu(null)
          }}>{blockMenuNode.attrs.locked ? '解除内容锁定' : '锁定内容（防 AI 改写）'}</button>
          <button type="button" role="menuitem" onClick={() => {
            const bid = String(blockMenuNode.attrs.blockId)
            const url = `${window.location.origin}${window.location.pathname}#block=${encodeURIComponent(bid)}`
            void navigator.clipboard?.writeText(url).catch(() => undefined)
            setBlockMenu(null)
          }}>复制此段链接</button>
          <span className="nb-menu-divider" aria-hidden="true" />
        </>
      )}
      <button type="button" role="menuitem" onClick={() => { editor.chain().focus().insertContentAt(blockMenu.pos, { type: 'paragraph' }).run(); setBlockMenu(null) }}>在上方插入</button>
      <button type="button" role="menuitem" onClick={() => { editor.chain().focus().insertContentAt(blockMenu.pos + blockMenu.size, { type: 'paragraph' }).run(); setBlockMenu(null) }}>在下方插入</button>
      <span className="nb-menu-divider" aria-hidden="true" />
      <button type="button" role="menuitem" onClick={() => { const node = editor.state.doc.nodeAt(blockMenu.pos); if (node) editor.chain().focus().insertContentAt(blockMenu.pos + blockMenu.size, node.toJSON()).run(); setBlockMenu(null) }}>复制此块</button>
      {blockMenuText && <><button type="button" role="menuitem" onClick={() => { editor.chain().focus().setTextSelection(blockMenu.pos + 1).setParagraph().run(); setBlockMenu(null) }}>转为正文</button>
      <button type="button" role="menuitem" onClick={() => { editor.chain().focus().setTextSelection(blockMenu.pos + 1).setHeading({ level: 1 }).run(); setBlockMenu(null) }}>转为一级标题</button>
      <button type="button" role="menuitem" onClick={() => { editor.chain().focus().setTextSelection(blockMenu.pos + 1).setHeading({ level: 2 }).run(); setBlockMenu(null) }}>转为二级标题</button>
      </>}
      <button type="button" role="menuitem" disabled={blockMenu.pos === 0} onClick={() => { editor.chain().focus().setNodeSelection(blockMenu.pos).moveBlockUp().run(); setBlockMenu(null) }}>上移（Alt+↑）</button>
      <button type="button" role="menuitem" disabled={blockMenu.pos + blockMenu.size === editor.state.doc.content.size}
        onClick={() => { editor.chain().focus().setNodeSelection(blockMenu.pos).moveBlockDown().run(); setBlockMenu(null) }}>下移（Alt+↓）</button>
      <span className="nb-menu-divider" aria-hidden="true" />
      <button type="button" role="menuitem" onClick={() => { editor.chain().focus().setNodeSelection(blockMenu.pos).deleteSelection().run(); setBlockMenu(null) }} className="is-danger">删除此块</button>
    </div>}

    {editable && tableActive && <BubbleMenu editor={editor} pluginKey="notebook-table-toolbar"
      className="nb-table-bar" role="toolbar" aria-label="表格操作"
      options={{ offset: 8, flip: { padding: 12 }, shift: { padding: 12 }, scrollTarget: editorCanvas }}
      shouldShow={({ view, state }) => state.selection.empty && editor.isActive('table')
        && (view.hasFocus() || Boolean(document.activeElement?.closest('.nb-table-bar')))}
      onMouseDown={(event) => event.preventDefault()}>
      <span>表格</span>
      <button type="button" onClick={() => editor.chain().focus().addRowAfter().run()}>下方加行</button>
      <button type="button" onClick={() => editor.chain().focus().addColumnAfter().run()}>右侧加列</button>
      <button type="button" onClick={() => editor.chain().focus().deleteRow().run()}>删行</button>
      <button type="button" onClick={() => editor.chain().focus().deleteColumn().run()}>删列</button>
      <button type="button" className="is-danger" onClick={() => editor.chain().focus().deleteTable().run()}>删除表格</button>
    </BubbleMenu>}

    {imageInsertError && <p className="notebook-document-error" role="alert">{imageInsertError}</p>}
    <EditorContent editor={editor} />

    {editable && <SlashCommandMenu
      items={items}
      takeFocus={Boolean(slash && slash.from === slash.to)}
      activeIndex={slash?.index ?? 0}
      position={slash ? { left: slash.left, top: slash.top } : null}
      onHover={(index) => setSlash((state) => state ? { ...state, index } : state)}
      onSelect={(command) => runSlash(command)}
    />}

    {editable && math && <MathEditorDialog block={math.block} editing={math.editing} initialLatex={math.latex}
      onClose={closeMath} onConfirm={confirmMath} />}

    {editable && linkDialog && <div className="nb-modal-backdrop" role="dialog" aria-modal="true" aria-label="编辑链接"
      onMouseDown={(event) => { if (event.target === event.currentTarget) setLinkDialog(null) }}>
      <form className="nb-modal nb-link-dialog" onSubmit={submitLink}>
        <header className="nb-modal-head">
          <h2>编辑链接</h2>
          <button type="button" aria-label="关闭链接编辑" onClick={() => setLinkDialog(null)}>×</button>
        </header>
        <label className="nb-link-field">
          <span>链接地址（留空则移除链接）</span>
          <input
            autoFocus
            type="text"
            value={linkDialog.value}
            placeholder="https://example.com"
            onChange={(event) => setLinkDialog({ value: event.target.value })}
          />
        </label>
        {linkDialog.error && <p className="nb-gen-error" role="alert">{linkDialog.error}</p>}
        <div className="nb-modal-actions">
          <button type="button" onClick={() => setLinkDialog(null)}>取消</button>
          {editor.isActive('link') && (
            <button type="button" className="is-danger" onClick={() => {
              editor.chain().focus().extendMarkRange('link').unsetLink().run()
              setLinkDialog(null)
            }}>移除链接</button>
          )}
          <button type="submit" className="primary-button">确定</button>
        </div>
      </form>
    </div>}
  </div>
})
