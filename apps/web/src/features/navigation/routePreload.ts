import { warmBotanicalAssets, scheduleIdleTask } from '../forest/assetWarmup'
import type { SidebarNavId } from './sidebarNav'

let forestImport: Promise<typeof import('../../pages/ForestPage')> | undefined
let assistantImport: Promise<typeof import('../../pages/AssistantPage')> | undefined
let notebookImport: Promise<typeof import('../../pages/NotebookPage')> | undefined

export function loadForestPage() {
  forestImport ??= import('../../pages/ForestPage')
  return forestImport
}

export function loadAssistantPage() {
  assistantImport ??= import('../../pages/AssistantPage')
  return assistantImport
}

export function loadNotebookPage() {
  notebookImport ??= import('../../pages/NotebookPage')
  return notebookImport
}

function isTestEnv(): boolean {
  const env = import.meta.env as { MODE?: string; VITEST?: unknown } | undefined
  return env?.MODE === 'test' || Boolean(env?.VITEST)
}

export function preloadForSidebarNav(id: SidebarNavId): void {
  if (isTestEnv()) return
  if (id === 'forest') {
    warmBotanicalAssets()
    void loadForestPage()
  } else if (id === 'home') {
    warmBotanicalAssets()
  } else if (id === 'assistant') {
    void loadAssistantPage()
  } else if (id === 'courses') {
    void loadNotebookPage()
  }
}

export function scheduleWorkspaceWarmup(): () => void {
  if (isTestEnv()) return () => undefined
  return scheduleIdleTask(() => {
    warmBotanicalAssets()
    void loadForestPage()
    void loadAssistantPage()
    void loadNotebookPage()
  }, 300)
}
