import { api } from '../../api'

export async function existingSource(file: File) {
  if (!crypto.subtle || file.size > 64 * 1024 * 1024) return null
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
  const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  return (await api.checkDuplicateAsset(digest)).asset
}
