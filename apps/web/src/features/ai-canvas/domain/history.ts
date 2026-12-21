/**
 * 批次 02：每画布独立的命令撤销/重做栈（纯 TypeScript，无 React/Zustand 依赖）。
 * 参考：thoughtdag/src/store/slices/history.ts & tldraw HistoryManager 行为规范。
 */
import type { Canvas } from '../types'
import { applyCommand, type CanvasCommand } from './commands'

export interface HistoryEntry {
  redo: CanvasCommand
  undo: CanvasCommand
  label?: string
}

interface CanvasStack {
  undoStack: HistoryEntry[]
  redoStack: HistoryEntry[]
}

export class CanvasHistoryManager {
  private stacks = new Map<string, CanvasStack>()
  private readonly maxSteps: number

  constructor(maxSteps = 50) {
    this.maxSteps = maxSteps
  }

  private getStack(canvasId: string): CanvasStack {
    let s = this.stacks.get(canvasId)
    if (!s) {
      s = { undoStack: [], redoStack: [] }
      this.stacks.set(canvasId, s)
    }
    return s
  }

  /** 执行命令并压入撤销栈；无变化时不入栈；新编辑清空 redo */
  execute(canvas: Canvas, cmd: CanvasCommand, label?: string): { next: Canvas; changed: boolean } {
    const res = applyCommand(canvas, cmd)
    if (!res.changed || !res.inverse) return { next: canvas, changed: false }
    const stack = this.getStack(canvas.id)
    stack.undoStack.push({ redo: cmd, undo: res.inverse, label })
    if (stack.undoStack.length > this.maxSteps) {
      stack.undoStack.shift()
    }
    stack.redoStack = []
    return { next: res.next, changed: true }
  }

  undo(canvas: Canvas): { next: Canvas; changed: boolean; label?: string } {
    const stack = this.getStack(canvas.id)
    const entry = stack.undoStack.pop()
    if (!entry) return { next: canvas, changed: false }
    const res = applyCommand(canvas, entry.undo)
    if (!res.changed || !res.inverse) return { next: canvas, changed: false }
    stack.redoStack.push({ redo: res.inverse, undo: entry.undo, label: entry.label })
    return { next: res.next, changed: true, label: entry.label }
  }

  redo(canvas: Canvas): { next: Canvas; changed: boolean; label?: string } {
    const stack = this.getStack(canvas.id)
    const entry = stack.redoStack.pop()
    if (!entry) return { next: canvas, changed: false }
    const res = applyCommand(canvas, entry.redo)
    if (!res.changed || !res.inverse) return { next: canvas, changed: false }
    stack.undoStack.push({ redo: entry.redo, undo: res.inverse, label: entry.label })
    return { next: res.next, changed: true, label: entry.label }
  }

  canUndo(canvasId: string): boolean {
    return (this.stacks.get(canvasId)?.undoStack.length ?? 0) > 0
  }

  canRedo(canvasId: string): boolean {
    return (this.stacks.get(canvasId)?.redoStack.length ?? 0) > 0
  }

  renameKey(oldId: string, newId: string): void {
    if (oldId === newId) return
    const existing = this.stacks.get(oldId)
    if (existing) {
      this.stacks.set(newId, existing)
      this.stacks.delete(oldId)
    }
  }

  clear(canvasId: string): void {
    this.stacks.delete(canvasId)
  }

  clearAll(): void {
    this.stacks.clear()
  }
}
