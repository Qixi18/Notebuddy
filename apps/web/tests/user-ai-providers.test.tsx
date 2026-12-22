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

  await screen.findByText(/尚未添加个人服务商/)
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(chooser).getByRole('button', { name: 'DeepSeek' }))
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'deepseek-chat' } })
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenCalledWith('deepseek', {
    model: 'deepseek-chat', apiKey: 'synthetic-secret-value', isDefault: false,
  }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(dialog.textContent).not.toContain('synthetic-secret-value')
  expect(document.body.textContent).not.toContain('synthetic-secret-value')
})

test('missing encryption key disables personal credential entry with user-facing guidance', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: false, system_provider_available: true, providers: [],
  })
  render(<UserAIProvidersPanel />)

  const add = await screen.findByRole('button', { name: '添加服务商' })
  expect((add as HTMLButtonElement).disabled).toBe(true)
  expect(await screen.findByText('当前可以使用系统提供的 AI 服务。此环境暂未开放个人 API Key 配置。')).toBeTruthy()
  expect(screen.queryByText(/服务端尚未配置独立的凭据加密密钥/)).toBeNull()
})

test('unavailable system and unavailable credential storage shows one clear message without contradiction', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: false, system_provider_available: false, providers: [],
  })
  render(<UserAIProvidersPanel />)

  expect(await screen.findByText('当前环境暂未提供可用的 AI 服务，请联系管理员。')).toBeTruthy()
  expect(screen.queryByText(/你可以继续使用/)).toBeNull()
})

test('a failed provider read reports the real failure with retry instead of claiming unavailable personal config', async () => {
  authMocks.aiProviders.mockRejectedValueOnce(new Error('配置服务不可达'))
    .mockResolvedValueOnce({ credential_storage_available: true, providers: [] })
  render(<UserAIProvidersPanel />)

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('服务配置读取失败')
  expect(alert.textContent).toContain('配置服务不可达')
  expect(screen.queryByText(/暂未开放个人 API Key 配置/)).toBeNull()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  expect(await screen.findByText(/尚未添加个人服务商/)).toBeTruthy()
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
  await screen.findByText(/尚未添加个人服务商/)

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
  expect(screen.queryByText(/尚未添加个人服务商/)).toBeNull()

  await act(async () => {
    resolveRead?.({ credential_storage_available: true, providers: [] })
  })
  expect(await screen.findByText(/尚未添加个人服务商/)).toBeTruthy()
  expect((screen.getByRole('button', { name: '添加服务商' }) as HTMLButtonElement).disabled).toBe(false)
})

test('an editor cannot be closed by button or Escape while saving', async () => {
  authMocks.aiProviders.mockResolvedValue({ credential_storage_available: true, providers: [] })
  let resolveSave: ((value: unknown) => void) | undefined
  authMocks.saveAIProvider.mockImplementation(() => new Promise((resolve) => { resolveSave = resolve }))
  render(<UserAIProvidersPanel />)

  await screen.findByText(/尚未添加个人服务商/)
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
  await waitFor(() => expect(document.activeElement?.textContent).toBe('个人 API Key'))
})

test('first provider defaults save-as-default off when system default is usable and on when system default is unavailable', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true, providers: [],
  })
  authMocks.saveAIProvider.mockResolvedValue({ ...savedProvider('openai'), is_default: true })
  const view = render(<UserAIProvidersPanel />)

  await screen.findByText(/尚未添加个人服务商/)
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(chooser).getByRole('button', { name: 'OpenAI' }))
  const checkbox = (await screen.findByLabelText('保存后设为默认服务')) as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  fireEvent.click(checkbox)
  expect(checkbox.checked).toBe(true)
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-secret-value' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenCalledWith('openai', {
    model: 'gpt-4.1-mini', apiKey: 'synthetic-secret-value', isDefault: true,
  }))
  expect(await screen.findByText('OpenAI 配置已保存，并设为当前默认服务。')).toBeTruthy()

  view.unmount()
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: false, providers: [],
  })
  render(<UserAIProvidersPanel />)
  await screen.findByText('当前没有可用的默认服务，请添加个人 API Key 后使用 AI 功能。')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const chooser2 = await screen.findByRole('dialog', { name: '添加服务商' })
  fireEvent.click(within(chooser2).getByRole('button', { name: 'OpenAI' }))
  expect(((await screen.findByLabelText('保存后设为默认服务')) as HTMLInputElement).checked).toBe(true)
})

test('a second provider is not checked as default and saving it preserves the existing default', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [{ ...savedProvider('openai'), is_default: true }],
  })
  authMocks.saveAIProvider.mockResolvedValue({ ...savedProvider('deepseek'), is_default: false })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const checkbox = (await screen.findByLabelText('保存后设为默认服务')) as HTMLInputElement
  expect(checkbox.checked).toBe(false)
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-deepseek-key' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenCalledWith('deepseek', {
    model: 'deepseek-chat', apiKey: 'synthetic-deepseek-key', isDefault: false,
  }))
  expect(await screen.findByText('DeepSeek 配置已保存，当前默认服务保持不变。')).toBeTruthy()
})

test('the save-as-default checkbox can be manually changed when adding a second provider', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [{ ...savedProvider('openai'), is_default: true }],
  })
  authMocks.saveAIProvider.mockResolvedValue({ ...savedProvider('deepseek'), is_default: true })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  const checkbox = (await screen.findByLabelText('保存后设为默认服务')) as HTMLInputElement
  fireEvent.click(checkbox)
  expect(checkbox.checked).toBe(true)
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'synthetic-deepseek-key' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenCalledWith('deepseek', {
    model: 'deepseek-chat', apiKey: 'synthetic-deepseek-key', isDefault: true,
  }))
})

test('editing keeps a blank key, replaces a key when provided, and clears the frontend draft', async () => {
  const initial = savedProvider('openai')
  const afterModelEdit = { ...initial, model: 'gpt-4o' }
  authMocks.aiProviders
    .mockResolvedValueOnce({
      credential_storage_available: true, system_provider_available: true,
      providers: [initial],
    })
    .mockResolvedValue({
      credential_storage_available: true, system_provider_available: true,
      providers: [afterModelEdit],
    })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'gpt-4o' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenLastCalledWith('openai', {
    model: 'gpt-4o', apiKey: undefined, isDefault: false,
  }))
  fireEvent.click(await screen.findByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
  const keyInput = (await screen.findByLabelText('API Key')) as HTMLInputElement
  expect(keyInput.value).toBe('')
  fireEvent.change(keyInput, { target: { value: 'synthetic-replacement-key' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))

  await waitFor(() => expect(authMocks.saveAIProvider).toHaveBeenLastCalledWith('openai', {
    model: 'gpt-4o', apiKey: 'synthetic-replacement-key', isDefault: false,
  }))
  fireEvent.click(await screen.findByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
  expect(((await screen.findByLabelText('API Key')) as HTMLInputElement).value).toBe('')
})

test('deleting the default provider explains the system-default result and reloads server state', async () => {
  authMocks.aiProviders
    .mockResolvedValueOnce({
      credential_storage_available: true, system_provider_available: true,
      providers: [{ ...savedProvider('openai'), is_default: true }],
    })
    .mockResolvedValueOnce({
      credential_storage_available: true, system_provider_available: true, providers: [],
    })
  authMocks.deleteAIProvider.mockResolvedValue(undefined)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '删除服务' }))

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('删除后将使用 NoteBuddy 系统默认服务'))
  await waitFor(() => expect(authMocks.deleteAIProvider).toHaveBeenCalledWith('openai'))
  await waitFor(() => expect(authMocks.aiProviders).toHaveBeenCalledTimes(2))
  expect(await screen.findByText(/尚未添加个人服务商/)).toBeTruthy()
  expect(within(document.querySelector('.account-ai-system') as HTMLElement).getByText('当前默认')).toBeTruthy()
})

test('deleting a non-default provider says the current default is unchanged', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [
      { ...savedProvider('openai'), is_default: true },
      savedProvider('deepseek'),
    ],
  })
  authMocks.deleteAIProvider.mockResolvedValue(undefined)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
  render(<UserAIProvidersPanel />)

  await screen.findByText('DeepSeek')
  fireEvent.click(screen.getByLabelText('DeepSeek 操作'))
  const card = screen.getByLabelText('DeepSeek 操作').closest('article')
  expect(card).not.toBeNull()
  fireEvent.click(within(card as HTMLElement).getByRole('button', { name: '删除服务' }))

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('当前默认服务保持不变'))
  await waitFor(() => expect(authMocks.deleteAIProvider).toHaveBeenCalledWith('deepseek'))
})

test('provider cards show untested, testing and each finite connection-test result', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [savedProvider('openai')],
  })
  let resolveTest: ((value: unknown) => void) | undefined
  authMocks.testAIProvider.mockImplementation(() => new Promise((resolve) => { resolveTest = resolve }))
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  expect(screen.getByText('未测试')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  expect(screen.getByText('测试会发送一条短请求，可能产生少量供应商费用。')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
  expect(await screen.findByText('测试中…')).toBeTruthy()

  await act(async () => { resolveTest?.({ ok: false, status: 'invalid_key' }) })
  expect(await screen.findByText('认证失败')).toBeTruthy()
})

test.each([
  ['connected', '连接成功'],
  ['invalid_key', '认证失败'],
  ['model_or_request_unsupported', '模型或请求不受支持'],
  ['rate_limited', '限流'],
  ['network_unavailable', '网络不可用'],
  ['invalid_response', '响应格式无效'],
  ['provider_error', '其他供应商错误'],
])('connection test status %s renders as %s', async (status, label) => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [savedProvider('openai')],
  })
  authMocks.testAIProvider.mockResolvedValue({ ok: status === 'connected', status })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
  expect(await screen.findByText(label)).toBeTruthy()
})

test('system default availability comes from deployment configuration and cannot be switched when unavailable', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: false, providers: [],
  })
  render(<UserAIProvidersPanel />)

  expect(await screen.findByText('当前不可用')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '切换为默认服务' })).toBeNull()
  expect(screen.getByText(/系统默认服务当前未配置，且没有设置个人默认服务/)).toBeTruthy()
  expect(screen.queryByText(/你可以继续使用/)).toBeNull()
})

test('an unavailable system default is not advertised as usable while a personal default is selected', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: false,
    providers: [{ ...savedProvider('openai'), is_default: true }],
  })
  render(<UserAIProvidersPanel />)

  expect(await screen.findByText('当前不可用')).toBeTruthy()
  expect(screen.getByText('当前默认')).toBeTruthy()
  expect(screen.queryByText(/系统默认服务当前未配置，且没有设置个人默认服务/)).toBeNull()
})

test('the help text states the real feature coverage, encryption and billing boundaries', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true, providers: [],
  })
  render(<UserAIProvidersPanel />)

  await screen.findByText(/尚未添加个人服务商/)
  const help = screen.getByText('服务使用与数据安全说明').closest('details')
  expect(help?.textContent).toContain('AI 画布')
  expect(help?.textContent).toContain('Notebook 正文生成')
  expect(help?.textContent).toContain('资料直读/解析')
  expect(help?.textContent).toContain('仅在服务端加密保存')
  expect(help?.textContent).toContain('供应商侧费用由你承担')
  expect(help?.textContent).toContain('可能产生实际费用')
  expect(help?.textContent).toContain('按服务商独立限频')
  expect(help?.textContent).toContain('系统默认服务与个人配置相互独立')
  expect(help?.textContent).toContain('取决于实际部署配置')
})

test('previously tested provider omits contradictory untested badge and renders SVG action icon', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [{ ...savedProvider('deepseek'), model: 'deepseek-flash', last_tested_at: '2026-12-22T08:59:04Z' }],
  })
  render(<UserAIProvidersPanel />)

  await screen.findByText('DeepSeek')
  expect(screen.getByText(/最近测试：/)).toBeTruthy()
  expect(screen.queryByText('未测试')).toBeNull()
  const actionTrigger = screen.getByLabelText('DeepSeek 操作')
  expect(actionTrigger.querySelector('svg')).not.toBeNull()
})

test('changing only the save-as-default checkbox still triggers the unsaved-draft reminder', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [{ ...savedProvider('openai'), is_default: true }],
  })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByRole('button', { name: '添加服务商' }))
  fireEvent.click(await screen.findByLabelText('保存后设为默认服务'))
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(confirm).toHaveBeenCalledWith('配置尚未保存，确定放弃修改吗？')
  expect(screen.getByRole('dialog', { name: '添加服务商' })).toBeTruthy()
})

test('an unchanged save keeps the test status while a model or key change requires retesting', async () => {
  const provider = savedProvider('openai')
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [provider],
  })
  authMocks.testAIProvider.mockResolvedValue({ ok: true, status: 'connected' })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
  expect(await screen.findByText('连接成功')).toBeTruthy()

  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('连接成功')).toBeTruthy()

  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
  fireEvent.change(await screen.findByLabelText('模型名称'), { target: { value: 'gpt-4o' } })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('未测试')).toBeTruthy()
})

test('replacing the API key requires retesting the provider', async () => {
  const provider = savedProvider('openai')
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [provider],
  })
  authMocks.testAIProvider.mockResolvedValue({ ok: true, status: 'connected' })
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
  expect(await screen.findByText('连接成功')).toBeTruthy()

  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
  fireEvent.change(await screen.findByLabelText('API Key'), {
    target: { value: 'synthetic-replacement-key' },
  })
  fireEvent.click(screen.getByRole('button', { name: '加密保存' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('未测试')).toBeTruthy()
  expect(document.body.textContent).not.toContain('synthetic-replacement-key')
})

test('a failing connection test cannot be submitted twice and restores the controls', async () => {
  authMocks.aiProviders.mockResolvedValue({
    credential_storage_available: true, system_provider_available: true,
    providers: [savedProvider('openai')],
  })
  let rejectTest: ((reason?: unknown) => void) | undefined
  authMocks.testAIProvider.mockImplementation(() => new Promise((_resolve, reject) => {
    rejectTest = reject
  }))
  render(<UserAIProvidersPanel />)

  await screen.findByText('OpenAI')
  fireEvent.click(screen.getByLabelText('OpenAI 操作'))
  const testButton = screen.getByRole('button', { name: '测试连接' }) as HTMLButtonElement
  fireEvent.click(testButton)
  expect(await screen.findByText('测试中…')).toBeTruthy()
  expect((screen.getByRole('button', { name: '测试连接' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }))
  expect(authMocks.testAIProvider).toHaveBeenCalledTimes(1)

  await act(async () => {
    rejectTest?.(Object.assign(new Error('连接测试请求失败'), { status: 502 }))
  })
  expect(await screen.findByText('连接测试请求失败')).toBeTruthy()
  expect(await screen.findByText('其他供应商错误')).toBeTruthy()
  await waitFor(() => expect(
    (screen.getByRole('button', { name: '测试连接' }) as HTMLButtonElement).disabled,
  ).toBe(false))
})
