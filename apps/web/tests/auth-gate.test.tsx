import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { useEffect } from 'react'

const authMocks = vi.hoisted(() => ({ session: vi.fn(), identity: vi.fn() }))

vi.mock('../src/features/auth/authApi', () => ({
  authApi: { session: authMocks.session, identity: authMocks.identity },
}))

import { getExpectedUserId, setExpectedUserId } from '../src/api/http'
import { AuthGate } from '../src/features/auth/AuthPages'

afterEach(() => {
  cleanup()
  setExpectedUserId(undefined)
  vi.clearAllMocks()
})

test('rechecks the session and remounts the workspace after another tab changes accounts', async () => {
  const workspaceMounted = vi.fn()
  authMocks.session
    .mockResolvedValueOnce({ user: { id: 'account-a' } })
    .mockResolvedValueOnce({ user: { id: 'account-b' } })
  authMocks.identity
    .mockResolvedValueOnce({ id: 'account-a', status: 'active' })
    .mockResolvedValueOnce({ id: 'account-b', status: 'active' })

  function WorkspaceProbe() {
    useEffect(() => { workspaceMounted() }, [])
    return <div>已认证工作区</div>
  }
  render(<MemoryRouter><AuthGate><WorkspaceProbe /></AuthGate></MemoryRouter>)
  await screen.findByText('已认证工作区')
  expect(getExpectedUserId()).toBe('account-a')

  act(() => window.dispatchEvent(new Event('notebuddy:account-changed')))
  await waitFor(() => expect(getExpectedUserId()).toBe('account-b'))
  expect(authMocks.session).toHaveBeenCalledTimes(2)
  expect(authMocks.identity).toHaveBeenCalledTimes(2)
  expect(workspaceMounted).toHaveBeenCalledTimes(2)
  expect(screen.getByText('已认证工作区')).toBeTruthy()
})
