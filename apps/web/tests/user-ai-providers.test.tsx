import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const authMocks = vi.hoisted(() => ({
  aiProviders: vi.fn(),
  saveAIProvider: vi.fn(),
  makeDefaultAIProvider: vi.fn(),
  testAIProvider: vi.fn(),
  deleteAIProvider: vi.fn(),
}))

vi.mock('../src/features/auth/authApi', () => ({ authApi: authMocks }))
import { UserAIProvidersPanel } from '../src/features/auth/UserAIProvidersPanel'

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks() })

function savedProvider(providerType: 'openai' | 'deepseek') {
  return {
    provider_type: providerType,
    model: providerType === 'openai' ? 'gpt-4.1-mini' : 'deepseek-chat',
    is_enabled: true,
    is_default: false,
    key_configured: true,
    masked_key: '••••••••',
    last_tested_at: null,
  }
}

test('provider key is sent only on save, never rendered back, and provider choice is explicit', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  authMocks.saveAIProvider.mockResolvedValue({})
  render(<UserAIProvidersPanel />)

  await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(chooser).getByRole('button', { name: 'DeepSeek' }))
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'deepseek-chat' } })
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  const dialog = await screen.findByRole('dialog')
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

test('a failed provider read reports the real failure with retry instead of claiming missing encryption', async () => {
  authMocks.aiProviders.mockRejectedValueOnce(new Error('配置服务不可达'))
    .mockResolvedValueOnce({ credential_storage_available: true, providers: [] })
  render(<UserAIProvidersPanel />)

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('服务配置读取失败')
  expect(alert.textContent).toContain('配置服务不可达')
  expect(screen.queryByText(/服务端尚未配置独立的凭据加密密钥/)).toBeNull()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')).toBeTruthy()
  expect(screen.queryByText(/服务配置读取失败/)).toBeNull()
})

test('the remaining unconfigured provider opens its editor directly', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [savedProvider('openai')] })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  expect(await screen.findByRole('dialog', { name: '添加服务商' })).toBeTruthy()
  expect(screen.getByDisplayValue('DeepSeek')).toBeTruthy()
  expect(screen.queryByText('选择要添加的模型服务商')).toBeNull()
})

test('adding is unavailable once both supported providers are configured', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true,
    providers: [savedProvider('openai'), savedProvider('deepseek')],
  })
  render(<UserAIProvidersPanel />)

  await screen.findByText('已添加所有支持的个人服务商。')
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)
})

test('Escape closes the provider chooser and asks before discarding an unsaved editor draft', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  render(<UserAIProvidersPanel />)
  await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')

  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(chooser.isConnected).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const nextChooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(nextChooser).getByRole('button', { name: 'OpenAI' }))
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'gpt-4o' } })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(confirm).toHaveBeenCalledOnce()
  expect(screen.getByRole('dialog', { name: '添加服务商' })).toBeTruthy()
  confirm.mockReturnValue(true)
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '添加服务商' })))
})

test('provider configuration shows a loading state until the first read resolves', async () => {
  let resolveRead: ((value: unknown) => void) | undefined
  authMocks.aiProviders.mockImplementation(() => new Promise((resolve) => { resolveRead = resolve }))
  render(<UserAIProvidersPanel />)

  expect(screen.getByText('正在读取服务配置…')).toBeTruthy()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('正在读取默认服务…')).toBeTruthy()
  expect(screen.queryByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')).toBeNull()

  await act(async () => {
    resolveRead?.({ credential_storage_available: true, providers: [] })
  })
  expect(await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')).toBeTruthy()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(false)
})

test('an editor cannot be closed by button or Escape while saving', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  let resolveSave: ((value: unknown) => void) | undefined
  authMocks.saveAIProvider.mockImplementation(() => new Promise((resolve) => { resolveSave = resolve }))
  render(<UserAIProvidersPanel />)

  await screen.findByText('尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(chooser).getByRole('button', { name: 'OpenAI' }))
  fireEvent.change(await screen.findByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(screen.getByRole('button', { name: '正在保存…' })).toBeTruthy())
  expect((screen.getByRole('button', { name: '取消' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '关闭' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.getByRole('dialog', { name: '添加服务商' })).toBeTruthy()

  await act(async () => {
    resolveSave?.({})
  })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('a failed refresh keeps the last successful providers as stale read-only data', async () => {
  authMocks.aiProviders
    .mockResolvedValueOnce({ credential_storage_available: true, providers: [savedProvider('openai')] })
    .mockRejectedValueOnce(new Error('配置刷新失败'))
  authMocks.testAIProvider.mockResolvedValue({ ok: true, status: 'connected' })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))

  expect(await screen.findByText(/服务配置读取失败：配置刷新失败/)).toBeTruthy()
  expect(screen.getByText(/当前显示的是上次成功读取的配置，可能已过期/)).toBeTruthy()
  expect(screen.getByText('OpenAI')).toBeTruthy()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '设为默认' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '编辑配置' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '测试连接' }) as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByRole('button', { name: '删除服务' }) as HTMLButtonElement).disabled).toBe(true)
})

test('closing an editor whose add trigger is now disabled moves focus to the personal section heading', async () => {
  authMocks.aiProviders
    .mockResolvedValueOnce({ credential_storage_available: true, providers: [savedProvider('openai')] })
    .mockResolvedValueOnce({
      credential_storage_available: true,
      providers: [savedProvider('openai'), savedProvider('deepseek')],
    })
  authMocks.saveAIProvider.mockResolvedValue({})
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  fireEvent.change(await screen.findByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)
  await waitFor(() => expect(document.activeElement?.textContent).toBe('个人模型服务'))
})
