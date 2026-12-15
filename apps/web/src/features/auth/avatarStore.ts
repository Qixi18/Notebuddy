import { useEffect, useState } from 'react'
import { authorizedFetch } from '../../api/http'

type AvatarState = { ownerId: string | null; url: string | null }
let state: AvatarState = { ownerId: null, url: null }
let requestVersion = 0
const listeners = new Set<(value: AvatarState) => void>()

function publish(next: AvatarState): void {
  if (state.url && state.url !== next.url) URL.revokeObjectURL(state.url)
  state = next
  for (const listener of listeners) listener(state)
}

export async function refreshAccountAvatar(ownerId: string): Promise<void> {
  const version = ++requestVersion
  try {
    const response = await authorizedFetch('/api/v1/account/profile/avatar')
    const blob = await response.blob()
    if (version !== requestVersion) return
    publish({ ownerId, url: URL.createObjectURL(blob) })
  } catch (error) {
    if (version !== requestVersion) return
    if (error && typeof error === 'object' && 'status' in error && error.status === 404) {
      publish({ ownerId, url: null })
    }
  }
}

export function invalidateAccountAvatar(ownerId?: string): void {
  if (ownerId && state.ownerId !== ownerId) return
  requestVersion += 1
  publish({ ownerId: null, url: null })
}

export function useAccountAvatar(ownerId: string | null | undefined): string | null {
  const [, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!ownerId) {
      setUrl(null)
      return
    }
    const update = (value: AvatarState) => setUrl(value.ownerId === ownerId ? value.url : null)
    listeners.add(update)
    update(state)
    if (state.ownerId !== ownerId) void refreshAccountAvatar(ownerId)
    const refresh = () => { void refreshAccountAvatar(ownerId) }
    window.addEventListener('notebuddy:profile-changed', refresh)
    return () => {
      listeners.delete(update)
      window.removeEventListener('notebuddy:profile-changed', refresh)
    }
  }, [ownerId])
  return ownerId && state.ownerId === ownerId ? state.url : null
}
