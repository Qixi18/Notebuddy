import { afterEach, expect, test, vi } from 'vitest'
import { streamAgentMessage } from '../src/api/agent'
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

test('streamAgentMessage includes credentials, X-Expected-User-Id, and dispatches auth events on 401/409', async () => {
  setExpectedUserId('account-a')
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'authentication required' }), {
      status: 401, headers: { 'content-type': 'application/json' },
    }))
    .mockResolvedValueOnce(new Response(JSON.stringify({
      detail: { code: 'ACCOUNT_CHANGED', message: 'account changed; reload before retrying' },
    }), { status: 409, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)

  const authRequired = vi.fn()
  const accountChanged = vi.fn()
  window.addEventListener('notebuddy:auth-required', authRequired)
  window.addEventListener('notebuddy:account-changed', accountChanged)

  await expect(streamAgentMessage('conv-1', { question: 'hi' }, {})).rejects.toMatchObject({ status: 401 })
  expect(authRequired).toHaveBeenCalledOnce()
  const [, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit]
  expect(firstInit.credentials).toBe('include')
  expect(new Headers(firstInit.headers).get('X-Expected-User-Id')).toBe('account-a')

  await expect(streamAgentMessage('conv-1', { question: 'hi' }, {})).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' })
  expect(accountChanged).toHaveBeenCalledOnce()

  window.removeEventListener('notebuddy:auth-required', authRequired)
  window.removeEventListener('notebuddy:account-changed', accountChanged)
})
