import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

const authMocks = vi.hoisted(() => ({
  session: vi.fn(),
  identity: vi.fn(),
  sessions: vi.fn(),
  updateName: vi.fn(),
  accountClaimAvailability: vi.fn(),
  previewAccountClaim: vi.fn(),
  confirmAccountClaim: vi.fn(),
  claimEventStatus: vi.fn(),
}))
const CLAIM_PENDING_KEY = 'notebuddy:claim-pending'

vi.mock('../src/features/auth/authApi', () => ({
  authApi: {
    session: authMocks.session,
    identity: authMocks.identity,
    sessions: authMocks.sessions,
    updateName: authMocks.updateName,
    accountClaimAvailability: authMocks.accountClaimAvailability,
    previewAccountClaim: authMocks.previewAccountClaim,
    confirmAccountClaim: authMocks.confirmAccountClaim,
    claimEventStatus: authMocks.claimEventStatus,
  },
}))

import { AccountPage } from '../src/features/auth/AuthPages'

afterEach(() => {
  cleanup()
  window.sessionStorage.removeItem(CLAIM_PENDING_KEY)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

function prepareRegisteredAccount(userId = 'user-1') {
  authMocks.session.mockResolvedValue({
    user: { id: userId, name: 'Learner', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.accountClaimAvailability.mockResolvedValue({ available: false })
}

function renderAccountPage() {
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  return render(<RouterProvider router={router} />)
}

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
  authMocks.accountClaimAvailability.mockResolvedValue({ available: false })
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
  expect(authMocks.accountClaimAvailability).not.toHaveBeenCalled()
})

test('account claim authorization is not read from localStorage', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Learner', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.accountClaimAvailability.mockResolvedValue({ available: false })
  const getItem = vi.spyOn(Storage.prototype, 'getItem')
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect(await screen.findByText('Learner')).toBeTruthy()
  expect(getItem).not.toHaveBeenCalledWith('notebuddy.account-claim-authorization')
})

test('a verified account skips claim preview when there is no available authorization', async () => {
  prepareRegisteredAccount()
  renderAccountPage()

  expect(await screen.findByText('Learner')).toBeTruthy()
  expect(authMocks.accountClaimAvailability).toHaveBeenCalledOnce()
  expect(authMocks.previewAccountClaim).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '确认迁移资源' })).toBeNull()
})

test('a verified account can preview and confirm a cookie-backed claim', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Learner', email: 'learner@example.test', emailVerified: true },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.accountClaimAvailability.mockResolvedValue({ available: true })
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
  expect(JSON.parse(window.sessionStorage.getItem(CLAIM_PENDING_KEY) ?? 'null')).toMatchObject({
    eventId: 'event-1', userId: 'user-1',
  })
  // The page now shows both the notice and the claim progress, so assert the
  // claim-specific status instead of any role=status element.
  expect(await screen.findByText(/账户迁移状态：/)).toBeTruthy()
})

test('claim confirmation passes displayed manifest_hash to bind confirmation to the reviewed preview', async () => {
  prepareRegisteredAccount()
  authMocks.accountClaimAvailability.mockResolvedValue({ available: true })
  authMocks.previewAccountClaim.mockResolvedValue({
    ready: true, resource_counts: { courses: 2 }, total_bytes: 456, active_job_count: 0, conflict_codes: [],
    manifest_hash: 'c'.repeat(64), manifest_version: 1,
  })
  authMocks.confirmAccountClaim.mockResolvedValue({ eventId: 'event-hash-1', status: 'pending' })
  authMocks.claimEventStatus.mockResolvedValue({ eventId: 'event-hash-1', outboxStatus: 'pending', claim: null })

  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: '确认迁移资源' }))
  await waitFor(() => expect(authMocks.confirmAccountClaim).toHaveBeenCalledWith('c'.repeat(64)))
})

test('a saved event resumes status lookup after the account page is reopened', async () => {
  prepareRegisteredAccount()
  window.sessionStorage.setItem(CLAIM_PENDING_KEY, JSON.stringify({
    eventId: 'saved-event', userId: 'user-1', startedAt: Date.now(),
  }))
  authMocks.claimEventStatus.mockResolvedValue({
    eventId: 'saved-event', outboxStatus: 'delivered',
    claim: { claim_status: 'pending', error_code: null },
  })

  renderAccountPage()
  expect(await screen.findByText('Learner')).toBeTruthy()
  await waitFor(() => expect(authMocks.claimEventStatus).toHaveBeenCalledWith('saved-event'), { timeout: 5000 })
})

test('timeout preserves eventId and manual lookup displays completed status', async () => {
  prepareRegisteredAccount()
  const pending = { eventId: 'timeout-event', userId: 'user-1', startedAt: Date.now() - 16 * 60 * 1000 }
  window.sessionStorage.setItem(CLAIM_PENDING_KEY, JSON.stringify(pending))
  authMocks.claimEventStatus.mockResolvedValue({
    eventId: pending.eventId, outboxStatus: 'delivered',
    claim: { claim_status: 'completed', error_code: null },
  })

  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: '重新查询迁移状态' }))
  expect(await screen.findByText(/迁移完成/)).toBeTruthy()
  expect(authMocks.claimEventStatus).toHaveBeenCalledWith(pending.eventId)
  expect(JSON.parse(window.sessionStorage.getItem(CLAIM_PENDING_KEY) ?? 'null')).toEqual(pending)
})

test('manual lookup displays a terminal blocked state', async () => {
  prepareRegisteredAccount()
  const pending = { eventId: 'review-event', userId: 'user-1', startedAt: Date.now() - 16 * 60 * 1000 }
  window.sessionStorage.setItem(CLAIM_PENDING_KEY, JSON.stringify(pending))
  authMocks.claimEventStatus.mockResolvedValue({
    eventId: pending.eventId, outboxStatus: 'delivered',
    claim: { claim_status: 'blocked', error_code: 'ownership_conflict' },
  })

  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: '重新查询迁移状态' }))
  expect(await screen.findByText(/迁移失败，账户已冻结/)).toBeTruthy()
  expect(screen.getByText(/ownership_conflict/)).toBeTruthy()
  expect(JSON.parse(window.sessionStorage.getItem(CLAIM_PENDING_KEY) ?? 'null')).toEqual(pending)
})

test('one account cannot query another account eventId', async () => {
  prepareRegisteredAccount('user-b')
  window.sessionStorage.setItem(CLAIM_PENDING_KEY, JSON.stringify({
    eventId: 'user-a-event', userId: 'user-a', startedAt: Date.now(),
  }))

  renderAccountPage()
  expect(await screen.findByText('Learner')).toBeTruthy()
  expect(authMocks.claimEventStatus).not.toHaveBeenCalled()
  expect(window.sessionStorage.getItem(CLAIM_PENDING_KEY)).not.toBeNull()
})

test('terminal claim polling stops and overlapping interval requests are prevented', async () => {
  prepareRegisteredAccount()
  window.sessionStorage.setItem(CLAIM_PENDING_KEY, JSON.stringify({
    eventId: 'terminal-event', userId: 'user-1', startedAt: Date.now(),
  }))
  let resolveStatus: ((value: unknown) => void) | undefined
  authMocks.claimEventStatus.mockImplementation(() => new Promise((resolve) => { resolveStatus = resolve }))
  vi.useFakeTimers()

  renderAccountPage()
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
  await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
  expect(authMocks.claimEventStatus).toHaveBeenCalledTimes(1)
  await act(async () => { await vi.advanceTimersByTimeAsync(7500) })
  expect(authMocks.claimEventStatus).toHaveBeenCalledTimes(1)

  await act(async () => {
    resolveStatus?.({
      eventId: 'terminal-event', outboxStatus: 'delivered',
      claim: { claim_status: 'completed', error_code: null },
    })
    await Promise.resolve()
    await Promise.resolve()
  })
  await act(async () => { await vi.advanceTimersByTimeAsync(10000) })
  expect(authMocks.claimEventStatus).toHaveBeenCalledTimes(1)
})
