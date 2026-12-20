import { getExpectedUserId } from '../../api/http'
import { readStorage, writeStorage } from '../../utils/safeStorage'

export type RecentNotebook = { notebookId: string; courseId: string | null; openedAt: number }
export function readRecentNotebooks(): RecentNotebook[] {
  const user = getExpectedUserId()
  if (!user) return []
  try {
    const value: unknown = JSON.parse(readStorage('notebuddy.recent.' + encodeURIComponent(user)) || '[]')
    return Array.isArray(value) ? value.filter((v): v is RecentNotebook => v && typeof v.notebookId === 'string' && (v.courseId === null || typeof v.courseId === 'string') && Number.isFinite(v.openedAt)).slice(0, 12) : []
  } catch { return [] }
}
export function recordRecentNotebook(notebookId: string, courseId?: string | null) {
  const user = getExpectedUserId()
  if (!user) return
  const entries = [{ notebookId, courseId: courseId ?? null, openedAt: Date.now() }, ...readRecentNotebooks().filter(v => v.notebookId !== notebookId)].slice(0, 12)
  writeStorage('notebuddy.recent.' + encodeURIComponent(user), JSON.stringify(entries))
}
