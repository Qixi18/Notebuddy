import type { KnowledgeTreeView } from './sceneTypes'
import { getExpectedUserId } from '../../api/http'

type SceneSnapshot = { view?: KnowledgeTreeView; courseIds: string[] }
function storageKey(key: string) {
  const ownerId = getExpectedUserId()
  return ownerId
    ? `notebuddy.user.${encodeURIComponent(ownerId)}.scene.${key}`
    : `notebuddy.scene.${key}`
}
export function readSceneSnapshot(key: string): SceneSnapshot | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey(key)) ?? 'null') as SceneSnapshot | null
    if (!value || !Array.isArray(value.courseIds) || !value.courseIds.every(id => typeof id === 'string')) return undefined
    const v = value.view
    if (v && (!Number.isFinite(v.camera?.x) || !Number.isFinite(v.camera?.y) || !(v.camera?.k > 0) || !(v.viewport?.width > 0) || !(v.viewport?.height > 0) || !v.slots)) return { courseIds: value.courseIds }
    return value
  } catch { return undefined }
}
export function saveSceneSnapshot(key: string, value: SceneSnapshot) {
  try { sessionStorage.setItem(storageKey(key), JSON.stringify(value)) } catch { /* Scene remains usable without storage. */ }
}
