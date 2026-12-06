import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

const authMocks = vi.hoisted(() => ({
  session: vi.fn(),
  identity: vi.fn(),
  sessions: vi.fn(),
  updateName: vi.fn(),
}))

vi.mock('../src/features/auth/authApi', () => ({
  authApi: {
    session: authMocks.session,
    identity: authMocks.identity,
    sessions: authMocks.sessions,
    updateName: authMocks.updateName,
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
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect(await screen.findByText('访客 · 访客账户')).toBeTruthy()
  expect(screen.queryByText(/anonymous\.placeholder\.invalid/)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新发送验证邮件' })).toBeNull()
  expect(screen.getByText('完成账户认领后可绑定邮箱。')).toBeTruthy()
})
