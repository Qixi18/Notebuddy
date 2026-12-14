import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const authMocks = vi.hoisted(() => ({
  aiProviders: vi.fn(),
  saveAIProvider: vi.fn(),
  makeDefaultAIProvider: vi.fn(),
  testAIProvider: vi.fn(),
  deleteAIProvider: vi.fn(),
}))

vi.mock('../src/features/auth/authApi', () => ({ authApi: authMocks }))
import { UserAIProvidersPanel } from '../src/features/auth/UserAIProvidersPanel'

afterEach(() => { cleanup(); vi.clearAllMocks() })

test('provider key is sent only on save, never rendered back, and provider choice is explicit', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  authMocks.saveAIProvider.mockResolvedValue({})
  render(<UserAIProvidersPanel />)

  await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')
  fireEvent.change(screen.getByLabelText('选择要添加的模型服务商'), { target: { value: 'deepseek' } })
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'deepseek-chat' } })
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenCalledWith('deepseek', {
    model: 'deepseek-chat', apiKey: 'synthetic-secret-value', isDefault: true,
  }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(dialog.textContent).not.toContain('synthetic-secret-value')
  expect(document.body.textContent).not.toContain('synthetic-secret-value')
})

test('missing encryption key disables personal credential entry and explains why', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: false, providers: [] })
  render(<UserAIProvidersPanel />)

  const add = await screen.findByRole('button', { name: '添加服务商' })
  expect((add as HTMLButtonElement).disabled).toBe(true)
  expect(await screen.findByText(/服务端尚未配置独立的凭据加密密钥/)).toBeTruthy()
})
