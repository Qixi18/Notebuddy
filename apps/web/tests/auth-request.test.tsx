import { afterEach, expect, test, vi } from 'vitest'
import { request, setExpectedUserId } from '../src/api/http'

afterEach(() => {
  vi.unstubAllGlobals()
  setExpectedUserId(undefined)
})

test('signals account change so the authenticated workspace can discard stale identity state', async () => {
  setExpectedUserId('account-a')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({
    detail: { code: 'ACCOUNT_CHANGED', message: 'account changed; reload before retrying' },
  }), { status: 409, headers: { 'content-type': 'application/json' } })))
  const accountChanged = vi.fn()
  window.addEventListener('notebuddy:account-changed', accountChanged)

  await expect(request('/api/v1/courses')).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(accountChanged).toHaveBeenCalledOnce()

  window.removeEventListener('notebuddy:account-changed', accountChanged)
})
