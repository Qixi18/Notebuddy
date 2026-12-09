import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const authMocks = vi.hoisted(() => ({
  publicConfig: vi.fn(),
  signUp: vi.fn(), sendVerification: vi.fn(), verifyEmailCode: vi.fn(), requestSignInCode: vi.fn(),
  signInWithCode: vi.fn(), requestPasswordReset: vi.fn(), resetPasswordWithCode: vi.fn(),
  signIn: vi.fn(), identity: vi.fn(), anonymous: vi.fn(), clearDesktopSession: vi.fn(),
}))

vi.mock('../src/features/auth/authApi', () => ({ authApi: authMocks }))

import { ApiError } from '../src/api/http'
import { AuthPage } from '../src/features/auth/AuthPages'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks() })

test('registration verifies the address with a six digit email code before login', async () => {
  authMocks.signUp.mockResolvedValue({ user: { id: 'user-1' } })
  authMocks.verifyEmailCode.mockResolvedValue({ status: true })
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  fireEvent.click(screen.getByRole('button', { name: '创建账户' }))
  fireEvent.change(screen.getByLabelText('昵称'), { target: { value: 'Learner' } })
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'learner@example.test' } })
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: 'Passw0rd!example' } })
  fireEvent.click(screen.getByRole('button', { name: '注册并发送验证码' }))
  await screen.findByLabelText('6 位邮箱验证码')
  expect(authMocks.signUp).toHaveBeenCalledWith('Learner', 'learner@example.test', 'Passw0rd!example')

  fireEvent.change(screen.getByLabelText('6 位邮箱验证码'), { target: { value: '012345' } })
  fireEvent.click(screen.getByRole('button', { name: '验证邮箱' }))
  await waitFor(() => expect(authMocks.verifyEmailCode).toHaveBeenCalledWith('learner@example.test', '012345'))
  expect(await screen.findByText('邮箱验证成功，现在可以登录。')).toBeTruthy()
})

test('passwordless sign-in requests and submits an email OTP', async () => {
  vi.stubGlobal('location', { reload: vi.fn() })
  authMocks.requestSignInCode.mockResolvedValue({ success: true })
  authMocks.signInWithCode.mockResolvedValue({ user: { id: 'user-1' }, session: { id: 'session-1', expiresAt: '' } })
  authMocks.identity.mockResolvedValue({ id: 'user-1', status: 'active' })
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  fireEvent.click(screen.getByRole('button', { name: '改用邮箱验证码登录' }))
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'learner@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '发送登录验证码' }))
  await screen.findByLabelText('6 位邮箱验证码')
  expect(authMocks.requestSignInCode).toHaveBeenCalledWith('learner@example.test')

  fireEvent.change(screen.getByLabelText('6 位邮箱验证码'), { target: { value: '654321' } })
  fireEvent.click(screen.getByRole('button', { name: '验证码登录' }))
  await waitFor(() => expect(authMocks.signInWithCode).toHaveBeenCalledWith('learner@example.test', '654321'))
})

test('password reset verifies the email OTP before replacing the password', async () => {
  authMocks.requestPasswordReset.mockResolvedValue({ success: true })
  authMocks.resetPasswordWithCode.mockResolvedValue({ success: true })
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  fireEvent.click(screen.getByRole('button', { name: '忘记密码' }))
  fireEvent.change(screen.getByLabelText('邮箱'), { target: { value: 'learner@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '发送重置验证码' }))
  await screen.findByLabelText('6 位邮箱验证码')
  fireEvent.change(screen.getByLabelText('6 位邮箱验证码'), { target: { value: '123456' } })
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'NewPassw0rd!example' } })
  fireEvent.click(screen.getByRole('button', { name: '重置密码' }))
  await waitFor(() => expect(authMocks.resetPasswordWithCode).toHaveBeenCalledWith(
    'learner@example.test', '123456', 'NewPassw0rd!example',
  ))
  expect(await screen.findByText('密码已重置，请使用新密码登录。')).toBeTruthy()
})

test('pending OTP pins email, shows resend cooldown, allows changing email, and localizes OTP errors', async () => {
  authMocks.requestSignInCode.mockResolvedValue({ success: true })
  authMocks.signInWithCode.mockRejectedValue(new ApiError('Invalid OTP', 400, 'INVALID_OTP'))
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  fireEvent.click(screen.getByRole('button', { name: '改用邮箱验证码登录' }))
  const emailInput = screen.getByLabelText('邮箱') as HTMLInputElement
  fireEvent.change(emailInput, { target: { value: 'learner@example.test' } })
  fireEvent.click(screen.getByRole('button', { name: '发送登录验证码' }))
  await screen.findByLabelText('6 位邮箱验证码')

  expect(emailInput.readOnly).toBe(true)
  const resendBtn = screen.getByRole('button', { name: /重新发送验证码（\d+s）/ }) as HTMLButtonElement
  expect(resendBtn.disabled).toBe(true)

  fireEvent.change(screen.getByLabelText('6 位邮箱验证码'), { target: { value: '999999' } })
  fireEvent.click(screen.getByRole('button', { name: '验证码登录' }))
  expect(await screen.findByText('验证码不正确，请核对邮件中的 6 位数字。')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '更换邮箱' }))
  expect(screen.queryByLabelText('6 位邮箱验证码')).toBeNull()
  expect((screen.getByLabelText('邮箱') as HTMLInputElement).readOnly).toBe(false)
})

test('localizes policy-disabled anonymous sign-in errors into Chinese', async () => {
  authMocks.publicConfig.mockResolvedValue({ allowAnonymous: true })
  authMocks.anonymous.mockRejectedValue(new ApiError('anonymous accounts are currently disabled', 403))
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '先以访客身份使用' }))
  expect(await screen.findByText('当前暂未开放访客试用，请使用邮箱注册或登录。')).toBeTruthy()
})

test('hides guest sign-in button when publicConfig disables anonymous accounts', async () => {
  authMocks.publicConfig.mockResolvedValue({ allowAnonymous: false })
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  await act(async () => {})
  expect(screen.queryByRole('button', { name: '先以访客身份使用' })).toBeNull()
})

test('exposes guest sign-in only after the policy explicitly allows it', async () => {
  let resolvePolicy!: (policy: { allowAnonymous: boolean }) => void
  authMocks.publicConfig.mockReturnValue(new Promise(resolve => { resolvePolicy = resolve }))
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  expect(screen.queryByRole('button', { name: '先以访客身份使用' })).toBeNull()
  await act(async () => { resolvePolicy({ allowAnonymous: true }) })
  expect(screen.getByRole('button', { name: '先以访客身份使用' })).toBeTruthy()
})

test.each([
  ['unavailable', () => Promise.reject(new ApiError('policy unavailable', 503))],
  ['missing', () => Promise.resolve({})],
  ['malformed', () => Promise.resolve({ allowAnonymous: 'true' })],
])('keeps sign-in available without a guest option when the policy is %s', async (_case, publicConfig) => {
  authMocks.publicConfig.mockImplementation(publicConfig)
  render(<MemoryRouter><AuthPage /></MemoryRouter>)

  await act(async () => {})
  expect(screen.queryByRole('button', { name: '先以访客身份使用' })).toBeNull()
  expect(screen.getByRole('button', { name: '创建账户' })).toBeTruthy()
})
