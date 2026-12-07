import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

const authMocks = vi.hoisted(() => ({
  session: vi.fn(),
  identity: vi.fn(),
  sessions: vi.fn(),
  updateName: vi.fn(),
  previewAccountClaim: vi.fn(),
  confirmAccountClaim: vi.fn(),
  claimEventStatus: vi.fn(),
}))

vi.mock('../src/features/auth/authApi', () => ({
  authApi: {
    session: authMocks.session,
    identity: authMocks.identity,
    sessions: authMocks.sessions,
    updateName: authMocks.updateName,
    previewAccountClaim: authMocks.previewAccountClaim,
    confirmAccountClaim: authMocks.confirmAccountClaim,
    claimEventStatus: authMocks.claimEventStatus,
  },
}))

import { AccountPage } from '../src/features/auth/AuthPages'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('a registered user can change and immediately see their display name', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Old Name', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.updateName.mockResolvedValue({
    user: { id: 'user-1', name: 'New Name', email: 'learner@example.test', emailVerified: true },
  })
  authMocks.previewAccountClaim.mockRejectedValue({ status: 404 })
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  const nameInput = await screen.findByRole('textbox', { name: '昵称' })
  fireEvent.change(nameInput, { target: { value: 'New Name' } })
  fireEvent.click(screen.getByRole('button', { name: '保存昵称' }))

  await waitFor(() => expect(authMocks.updateName).toHaveBeenCalledWith('New Name'))
  expect(await screen.findByText('New Name')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('资料已更新')
})

test('an anonymous account does not present its placeholder address as a real email', async () => {
  authMocks.session.mockResolvedValue({
    user: {
      id: 'guest-1', name: '访客', email: 'temp-guest@anonymous.placeholder.invalid',
      emailVerified: false, isAnonymous: true,
    },
    session: { id: 'guest-session', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.previewAccountClaim.mockRejectedValue({ status: 404 })
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect(await screen.findByText('访客 · 访客账户')).toBeTruthy()
  expect(screen.queryByText(/anonymous\.placeholder\.invalid/)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新发送验证邮件' })).toBeNull()
  expect(screen.getByText('完成账户认领后可绑定邮箱。')).toBeTruthy()
})

test('account claim authorization is not read from localStorage', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Learner', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.previewAccountClaim.mockRejectedValue({ status: 404 })
  const getItem = vi.spyOn(Storage.prototype, 'getItem')
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect(await screen.findByText('Learner')).toBeTruthy()
  expect(getItem).not.toHaveBeenCalledWith('notebuddy.account-claim-authorization')
})

test('a verified account can preview and confirm a cookie-backed claim', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Learner', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.previewAccountClaim.mockResolvedValue({
    ready: true, resource_counts: { courses: 1 }, total_bytes: 123, active_job_count: 0, conflict_codes: [],
  })
  authMocks.confirmAccountClaim.mockResolvedValue({ eventId: 'event-1', status: 'delivered' })
  authMocks.claimEventStatus.mockResolvedValue({ eventId: 'event-1', outboxStatus: 'delivered', claim: null })
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  const confirm = await screen.findByRole('button', { name: '确认迁移资源' })
  expect(authMocks.previewAccountClaim).toHaveBeenCalledWith()
  fireEvent.click(confirm)
  await waitFor(() => expect(authMocks.confirmAccountClaim).toHaveBeenCalledWith())
  // The page now shows both the notice and the claim progress, so assert the
  // claim-specific status instead of any role=status element.
  expect(await screen.findByText(/账户迁移状态：/)).toBeTruthy()
})
