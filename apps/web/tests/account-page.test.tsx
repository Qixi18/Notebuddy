import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

const authMocks = vi.hoisted(() => ({
  session: vi.fn(),
  identity: vi.fn(),
  sessions: vi.fn(),
  revokeSession: vi.fn(),
  revokeOtherSessions: vi.fn(),
  revokeSessions: vi.fn(),
  updateName: vi.fn(),
  accountClaimAvailability: vi.fn(),
  previewAccountClaim: vi.fn(),
  confirmAccountClaim: vi.fn(),
  claimEventStatus: vi.fn(),
  aiProviders: vi.fn(),
}))
const CLAIM_PENDING_KEY = 'notebuddy:claim-pending'

vi.mock('../src/features/auth/authApi', () => ({
  authApi: {
    session: authMocks.session,
    identity: authMocks.identity,
    sessions: authMocks.sessions,
    revokeSession: authMocks.revokeSession,
    revokeOtherSessions: authMocks.revokeOtherSessions,
    revokeSessions: authMocks.revokeSessions,
    updateName: authMocks.updateName,
    accountClaimAvailability: authMocks.accountClaimAvailability,
    previewAccountClaim: authMocks.previewAccountClaim,
    confirmAccountClaim: authMocks.confirmAccountClaim,
    claimEventStatus: authMocks.claimEventStatus,
    aiProviders: authMocks.aiProviders,
  },
}))

import { AccountPage } from '../src/features/auth/AuthPages'
import { ApiError } from '../src/api/http'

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
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  authMocks.accountClaimAvailability.mockResolvedValue({ available: false })
}

function renderAccountPage() {
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage initialSection="security" /> }], {
    initialEntries: ['/account'],
  })
  return render(<RouterProvider router={router} />)
}

test('switching away from unsaved settings asks before discarding the draft', async () => {
  prepareRegisteredAccount()
  renderAccountPage()
  await screen.findByRole('button', { name: '个性签名' })
  fireEvent.click(screen.getByRole('button', { name: '个性签名' }))
  fireEvent.change(screen.getByLabelText('个性签名'), { target: { value: '尚未保存的签名' } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.click(screen.getByRole('button', { name: '个人资料' }))
  expect(confirm).toHaveBeenCalledOnce()
  expect(screen.getByRole('heading', { name: '个性签名' })).toBeTruthy()
  expect((screen.getByLabelText('个性签名') as HTMLTextAreaElement).value).toBe('尚未保存的签名')
  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: '个人资料' }))
  expect(screen.getByRole('heading', { name: '个人资料' })).toBeTruthy()
})

test('a registered user can change and immediately see their display name', async () => {
  authMocks.session.mockResolvedValue({
    user: { id: 'user-1', name: 'Old Name', email: 'learner@example.test', emailVerified: true, createdAt: '2026-12-01T08:30:00.000Z' },
    session: { id: 'session-1', expiresAt: '2027-01-01T00:00:00.000Z' },
  })
  authMocks.identity.mockResolvedValue({ daily_ai_calls_used: 0, daily_ai_calls_limit: 10, storage_bytes_used: 0, storage_bytes_limit: 1048576 })
  authMocks.sessions.mockResolvedValue([])
  authMocks.updateName.mockResolvedValue({
    user: { id: 'user-1', name: 'New Name', email: 'learner@example.test', emailVerified: true },
  })
  authMocks.accountClaimAvailability.mockResolvedValue({ available: false })
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage initialSection="security" /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  fireEvent.click(await screen.findByRole('button', { name: /个人资料/ }))
  expect(screen.queryByText('注册时间')).toBeNull()
  expect(screen.queryByText(new Date('2026-12-01T08:30:00.000Z').toLocaleDateString())).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '编辑昵称' }))
  const nameInput = await screen.findByRole('textbox', { name: '新昵称' })
  fireEvent.change(nameInput, { target: { value: 'New Name' } })
  fireEvent.click(screen.getByRole('button', { name: '保存昵称' }))

  await waitFor(() => expect(authMocks.updateName).toHaveBeenCalledWith('New Name'))
  expect((await screen.findAllByText('New Name')).length).toBeGreaterThan(0)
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
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage initialSection="security" /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect(await screen.findByText('访客账户尚未绑定邮箱')).toBeTruthy()
  expect(screen.queryByText(/anonymous\.placeholder\.invalid/)).toBeNull()
  expect(screen.queryByRole('button', { name: '重新发送验证邮件' })).toBeNull()
  expect((screen.getByRole('button', { name: /AI 模型服务/ }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '账户安全' }))
  expect(screen.getAllByText(/访客账户/).length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: /访客账户迁移/ })).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: /访客账户迁移/ }))
  expect(screen.getByRole('button', { name: '升级并保留学习数据' })).toBeTruthy()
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
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage initialSection="security" /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  expect((await screen.findAllByText('Learner')).length).toBeGreaterThan(0)
  expect(getItem).not.toHaveBeenCalledWith('notebuddy.account-claim-authorization')
})

test('a verified account skips claim preview when there is no available authorization', async () => {
  prepareRegisteredAccount()
  renderAccountPage()

  expect((await screen.findAllByText('Learner')).length).toBeGreaterThan(0)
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
  const router = createMemoryRouter([{ path: '/account', element: <AccountPage initialSection="security" /> }], {
    initialEntries: ['/account'],
  })
  render(<RouterProvider router={router} />)

  fireEvent.click(screen.getByRole('button', { name: '账户安全' }))
  fireEvent.click(await screen.findByRole('button', { name: /访客账户迁移/ }))
  const confirm = await screen.findByRole('button', { name: '确认迁移资源' })
  expect(authMocks.previewAccountClaim).toHaveBeenCalledWith()
  fireEvent.click(confirm)
  await waitFor(() => expect(authMocks.confirmAccountClaim).toHaveBeenCalledWith())
  expect(JSON.parse(window.sessionStorage.getItem(CLAIM_PENDING_KEY) ?? 'null')).toMatchObject({
    eventId: 'event-1', userId: 'user-1',
  })
  // The page now shows both the notice and the claim progress, so assert the
  // claim-specific status instead of any role=status element.
  expect((await screen.findAllByText(/账户迁移状态：/)).length).toBeGreaterThan(0)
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
  fireEvent.click(screen.getByRole('button', { name: '账户安全' }))
  fireEvent.click(await screen.findByRole('button', { name: /访客账户迁移/ }))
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
  expect((await screen.findAllByText('Learner')).length).toBeGreaterThan(0)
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
  fireEvent.click(await screen.findByRole('button', { name: '账户安全' }))
  fireEvent.click(await screen.findByRole('button', { name: /访客账户迁移/ }))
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
  fireEvent.click(await screen.findByRole('button', { name: '账户安全' }))
  fireEvent.click(await screen.findByRole('button', { name: /访客账户迁移/ }))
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
  expect((await screen.findAllByText('Learner')).length).toBeGreaterThan(0)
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


test('account menu opens real storage data and returns to menu', async () => {
  prepareRegisteredAccount()
  const router = createMemoryRouter([{ path: '/', element: <AccountPage /> }])
  render(<RouterProvider router={router} />)
  expect((await screen.findAllByText('learner@example.test')).length).toBeGreaterThan(0)
  expect(screen.getAllByText('0 MB / 1 MB').length).toBeGreaterThan(0)
  expect(screen.getByRole('progressbar', { name: '存储空间使用比例' })).toBeTruthy()
})


test('signature settings opens inside the account dialog and returns to its menu', async () => {
  prepareRegisteredAccount()
  const router = createMemoryRouter([{ path: '/', element: <AccountPage /> }])
  render(<RouterProvider router={router} />)
  await screen.findAllByText('learner@example.test')
  fireEvent.click(screen.getByRole('button', { name: '个性签名' }))
  expect(screen.getByRole('heading', { name: '个性签名' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '返回账户菜单' }))
  expect(screen.getByRole('button', { name: '个人资料' })).toBeTruthy()
})

test('sessions are loaded lazily and stale sessions prompt re-login only inside device management', async () => {
  prepareRegisteredAccount()
  authMocks.sessions.mockRejectedValue(new ApiError('为了保护账户安全，请重新登录后管理登录设备。', 403, 'SESSION_NOT_FRESH'))
  const router = createMemoryRouter([
    { path: '/account', element: <AccountPage initialSection="profile" /> },
    { path: '/auth', element: <div>auth-screen</div> },
  ], { initialEntries: ['/account'] })
  render(<RouterProvider router={router} />)

  expect((await screen.findAllByText('learner@example.test')).length).toBeGreaterThan(0)
  expect(authMocks.sessions).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: '账户安全' }))
  fireEvent.click(screen.getByRole('button', { name: /设备与会话/ }))
  await waitFor(() => expect(authMocks.sessions).toHaveBeenCalledOnce())
  expect(await screen.findByText(/查看和管理登录设备前需要重新登录/)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重新登录' }))
  expect(await screen.findByText('auth-screen')).toBeTruthy()
})

test('identity and profile remain available when session list fails inside device management', async () => {
  prepareRegisteredAccount()
  authMocks.sessions.mockRejectedValue(new Error('会话读取失败'))
  const router = createMemoryRouter([{ path: '/', element: <AccountPage initialSection="security" /> }])
  render(<RouterProvider router={router} />)
  await screen.findAllByText('learner@example.test')
  expect(authMocks.sessions).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /设备与会话/ }))
  expect((await screen.findByRole('alert')).textContent).toContain('会话读取失败')
  expect(screen.getAllByText('learner@example.test').length).toBeGreaterThan(0)
  expect(screen.getAllByText('0 MB / 1 MB').length).toBeGreaterThan(0)
})


test('security sections show their own content and reset deletion confirmation', async () => {
  prepareRegisteredAccount()
  renderAccountPage()
  await screen.findAllByText('learner@example.test')
  fireEvent.click(screen.getByRole('button', { name: /修改密码/ }))
  expect(screen.getByLabelText('当前密码')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '退出其他设备' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '返回安全选项' }))
  fireEvent.click(screen.getByRole('button', { name: /设备与会话/ }))
  expect(screen.getByRole('button', { name: '退出其他设备' })).toBeTruthy()
  expect(screen.queryByLabelText('当前密码')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '返回安全选项' }))
  fireEvent.click(screen.getByRole('button', { name: /注销账户/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: '我已了解注销风险' }))
  fireEvent.click(screen.getByRole('button', { name: '返回安全选项' }))
  fireEvent.click(screen.getByRole('button', { name: /注销账户/ }))
  expect((screen.getByRole('checkbox', { name: '我已了解注销风险' }) as HTMLInputElement).checked).toBe(false)
  expect((screen.getByRole('button', { name: '申请注销账户' }) as HTMLButtonElement).disabled).toBe(true)
})

test('cancelling session revocation leaves the current and other sessions active', async () => {
  prepareRegisteredAccount()
  authMocks.sessions.mockResolvedValue([
    { id: 'session-1', createdAt: '2026-12-14T07:00:00.000Z', expiresAt: '2027-01-13T07:00:00.000Z' },
    { id: 'session-2', createdAt: '2026-12-13T07:00:00.000Z', expiresAt: '2027-01-12T07:00:00.000Z', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' },
  ])
  vi.spyOn(window, 'confirm').mockReturnValue(false)
  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: /设备与会话/ }))
  const sessionLabels = await screen.findAllByText(/^(当前登录|其他登录)$/)
  expect(sessionLabels[0].textContent).toBe('当前登录')
  expect(sessionLabels[1].textContent).toBe('其他登录')
  expect(screen.getByText('Windows · Edge')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: '撤销此登录' })[0])
  fireEvent.click(screen.getByRole('button', { name: '退出其他设备' }))
  fireEvent.click(screen.getByRole('button', { name: '退出所有设备' }))
  expect(authMocks.revokeSession).not.toHaveBeenCalled()
  expect(authMocks.revokeOtherSessions).not.toHaveBeenCalled()
  expect(authMocks.revokeSessions).not.toHaveBeenCalled()
})

test('switching away from an unsaved profile edit asks before discarding the edit', async () => {
  prepareRegisteredAccount()
  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: /个人资料/ }))
  fireEvent.click(screen.getByRole('button', { name: '编辑昵称' }))
  fireEvent.change(screen.getByRole('textbox', { name: '新昵称' }), { target: { value: '待保存昵称' } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)

  fireEvent.click(screen.getByRole('button', { name: /账户安全/ }))
  expect(confirm).toHaveBeenCalledOnce()
  expect((screen.getByRole('textbox', { name: '新昵称' }) as HTMLInputElement).value).toBe('待保存昵称')

  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: /账户安全/ }))
  expect(screen.getByRole('heading', { name: '账户安全' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /个人资料/ }))
  expect(screen.queryByRole('textbox', { name: '新昵称' })).toBeNull()
})

test('switching away from an unsaved provider editor asks before discarding it', async () => {
  prepareRegisteredAccount()
  renderAccountPage()
  fireEvent.click(await screen.findByRole('button', { name: /AI 模型服务/ }))
  await screen.findByText(/尚未添加个人服务商/)
  fireEvent.click(await screen.findByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(chooser.querySelectorAll('.account-ai-chooser-options button')[1] as HTMLButtonElement)
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'deepseek-reasoner' } })

  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.click(screen.getByRole('button', { name: /个人资料/ }))
  expect(confirm).toHaveBeenCalledOnce()
  expect(screen.getByRole('dialog', { name: '添加服务商' })).toBeTruthy()

  confirm.mockReturnValue(true)
  fireEvent.click(screen.getByRole('button', { name: /个人资料/ }))
  expect(screen.getByRole('heading', { name: '个人资料' })).toBeTruthy()
})

test('the administration entry is shown only for an enabled administrator', async () => {
  prepareRegisteredAccount()
  authMocks.identity.mockResolvedValue({
    daily_ai_calls_used: 0, daily_ai_calls_limit: 10,
    storage_bytes_used: 0, storage_bytes_limit: 1048576,
    role: 'admin', user_admin_enabled: true,
  })
  renderAccountPage()

  const entry = await screen.findByRole('link', { name: /用户系统管理/ })
  expect(entry.getAttribute('href')).toBe('/admin/user-system')
})
