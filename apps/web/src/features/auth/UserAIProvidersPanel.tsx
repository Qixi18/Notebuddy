import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { authApi, type UserAIProvider } from './authApi'

type ProviderType = UserAIProvider['provider_type']
type ProviderLoadState = 'loading' | 'ready' | 'error'

const supportedProviders = ['openai', 'deepseek'] as const
const providerNames: Record<ProviderType, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
}
const suggestedModels: Record<ProviderType, string> = {
  openai: 'gpt-4.1-mini',
  deepseek: 'deepseek-chat',
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试。'
}

function testStatus(status: string): string {
  if (status === 'connected') return '连接正常'
  if (status === 'invalid_key') return 'API Key 未通过验证'
  if (status === 'rate_limited') return '供应商暂时限流，请稍后重试'
  if (status === 'response_too_large') return '供应商返回内容异常'
  return '暂时无法连接，请检查供应商状态后重试'
}

export function UserAIProvidersPanel({ onDraftStateChange }: {
  onDraftStateChange?: (dirty: boolean, saving: boolean) => void
} = {}) {
  const [providers, setProviders] = useState<UserAIProvider[]>([])
  const [storageAvailable, setStorageAvailable] = useState<boolean | null>(null)
  const [loadState, setLoadState] = useState<ProviderLoadState>('loading')
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<ProviderType | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [model, setModel] = useState('')
  const [initialModel, setInitialModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const triggerRef = useRef<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement>(null)
  const personalHeadingRef = useRef<HTMLHeadingElement>(null)
  const editorRef = useRef<HTMLFormElement>(null)
  const chooserRef = useRef<HTMLDivElement>(null)
  const reloadingRef = useRef(false)

  const providerMap = useMemo(() => new Map(providers.map((item) => [item.provider_type, item])), [providers])
  const availableProviders = supportedProviders.filter((providerType) => !providerMap.has(providerType))
  const configurationReady = loadState === 'ready'
  const operationAvailable = configurationReady && !busy
  const storageReady = storageAvailable === true
  const canAddProvider = operationAvailable && storageReady && availableProviders.length > 0
  const canEditProvider = operationAvailable && storageReady
  const canTestProvider = operationAvailable && storageReady
  const canManageProvider = operationAvailable
  const credentialUnavailable = configurationReady && storageAvailable === false
  const dialogOpen = Boolean(editing || choosing)
  const editorDirty = Boolean(editing) && (model !== initialModel || apiKey.trim().length > 0)

  useEffect(() => {
    onDraftStateChange?.(editorDirty, busy)
  }, [editorDirty, busy, onDraftStateChange])

  useEffect(() => () => { onDraftStateChange?.(false, false) }, [onDraftStateChange])

  async function reload() {
    if (reloadingRef.current) return
    reloadingRef.current = true
    setLoadState('loading')
    setLoadError('')
    try {
      const result = await authApi.aiProviders()
      setStorageAvailable(result.credential_storage_available)
      setProviders(result.providers)
      setError('')
      setLoadState('ready')
    } catch (reason) {
      // Keep the last successful list and never report a missing encryption key on a read failure.
      setLoadError(errorText(reason))
      setLoadState('error')
    } finally {
      reloadingRef.current = false
    }
  }

  useEffect(() => { void reload() }, [])

  function restoreFocus() {
    requestAnimationFrame(() => {
      const trigger = triggerRef.current
      if (trigger && trigger.isConnected && !trigger.matches(':disabled')) {
        trigger.focus()
        return
      }
      const fallback = addButtonRef.current
      if (fallback && !fallback.disabled) {
        fallback.focus()
        return
      }
      personalHeadingRef.current?.focus()
    })
  }

  function openEditor(providerType: ProviderType, trigger?: HTMLElement | null) {
    if (!operationAvailable || !storageReady) return
    if (trigger) triggerRef.current = trigger
    const existing = providerMap.get(providerType)
    const nextModel = existing?.model ?? suggestedModels[providerType]
    setEditing(providerType)
    setChoosing(false)
    setModel(nextModel)
    setInitialModel(nextModel)
    setApiKey('')
    setError('')
    setNotice('')
  }

  function closeEditor() {
    if (busy) return
    if ((model !== initialModel || apiKey.trim()) && !window.confirm('配置尚未保存，确定放弃修改吗？')) return
    setEditing(null)
    setApiKey('')
    setError('')
    restoreFocus()
  }

  function closeChooser() {
    if (busy) return
    setChoosing(false)
    restoreFocus()
  }

  function beginAdd(trigger: HTMLButtonElement) {
    if (!canAddProvider) return
    triggerRef.current = trigger
    setError('')
    setNotice('')
    if (availableProviders.length === 1) {
      openEditor(availableProviders[0], trigger)
      return
    }
    setChoosing(true)
  }

  useEffect(() => {
    if (!choosing) return
    const frame = requestAnimationFrame(() => {
      chooserRef.current?.querySelector<HTMLElement>('.account-ai-chooser-options button')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [choosing])

  useEffect(() => {
    if (!editing) return
    const frame = requestAnimationFrame(() => {
      const input = editorRef.current?.querySelector<HTMLElement>('input:not([readonly])')
      ;(input ?? editorRef.current?.querySelector<HTMLElement>('button'))?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [editing])

  /* 二级弹窗打开时接管 Escape/Tab：Escape 只关闭最上层弹窗，焦点留在该 dialog 内。 */
  useEffect(() => {
    if (!dialogOpen) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (editing) closeEditor()
        else closeChooser()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = editorRef.current ?? chooserRef.current
      if (!dialog) return
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')).filter((item) => item.getClientRects().length > 0)
      if (!controls.length) { event.preventDefault(); return }
      event.preventDefault()
      event.stopPropagation()
      const active = document.activeElement instanceof HTMLElement ? controls.indexOf(document.activeElement) : -1
      const step = event.shiftKey ? -1 : 1
      controls[active < 0 ? 0 : (active + step + controls.length) % controls.length].focus()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
    // closeEditor/closeChooser 读取当前草稿状态，状态变化时重新绑定以保持最新判断。
  }, [dialogOpen, editing, choosing, busy, model, initialModel, apiKey])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || !operationAvailable || !storageReady) return
    const providerType = editing
    const current = providerMap.get(providerType)
    if (!current?.key_configured && !apiKey.trim()) {
      setError('请填写 API Key。保存后不会再次显示。')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.saveAIProvider(providerType, { model: model.trim(), apiKey: apiKey.trim() || undefined, isDefault: current?.is_default ?? true })
      setApiKey('')
      setEditing(null)
      await reload()
      setNotice(`${providerNames[providerType]} 配置已加密保存。`)
      restoreFocus()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function makeDefault(providerType: ProviderType | null) {
    if (!configurationReady || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.makeDefaultAIProvider(providerType)
      await reload()
      setNotice(providerType ? `${providerNames[providerType]} 已设为默认模型服务。` : '已切换为 Notebuddy 默认服务。')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function test(providerType: ProviderType) {
    if (!configurationReady || busy || !storageReady) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await authApi.testAIProvider(providerType)
      setNotice(`${providerNames[providerType]}：${testStatus(result.status)}`)
      await reload()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function remove(providerType: ProviderType) {
    if (!configurationReady || busy) return
    if (!window.confirm(`删除 ${providerNames[providerType]} 配置？之后的新请求会使用 Notebuddy 默认服务。`)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.deleteAIProvider(providerType)
      await reload()
      setNotice(`${providerNames[providerType]} 密钥已删除。`)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="account-ai-panel" aria-label="AI 模型服务">
      <section className="account-ai-system" aria-labelledby="account-ai-system-title">
        <h3 id="account-ai-system-title">系统默认服务</h3>
        <article className="account-ai-card account-ai-managed">
          <span className="account-ai-mark" aria-hidden="true">N</span>
          <div className="account-ai-card-copy">
            <strong>Notebuddy 默认服务</strong>
            <small>系统托管 · 无需配置 API Key</small>
          </div>
          {loadState === 'ready'
            ? (!providers.some((item) => item.is_default)
              ? <span className="account-ai-default">当前默认</span>
              : <button className="account-inline-action" type="button" disabled={!operationAvailable} onClick={() => void makeDefault(null)}>切换为默认服务</button>)
            : <span className="account-ai-state">{loadState === 'loading' ? '正在读取默认服务…' : '默认服务状态未知'}</span>}
        </article>
      </section>

      <section className="account-ai-personal" aria-labelledby="account-ai-personal-title">
        <header className="account-ai-section-header">
          <h3 id="account-ai-personal-title" ref={personalHeadingRef} tabIndex={-1}>个人模型服务</h3>
          <button ref={addButtonRef} className="account-ai-add" type="button" disabled={!canAddProvider} onClick={(event) => beginAdd(event.currentTarget)}>添加服务商</button>
        </header>

        {credentialUnavailable && <p className="account-ai-warning" role="status">服务端尚未配置独立的凭据加密密钥，个人 API Key 暂不能保存。现有账户设置不受影响。</p>}

        {loadState === 'loading' && providers.length === 0 && <p className="account-ai-state">正在读取服务配置…</p>}
        {loadState === 'loading' && providers.length > 0 && <p className="account-ai-state">正在重新读取服务配置…</p>}
        {loadState === 'error' && (
          <div className="account-ai-load-error" role="alert">
            <span>服务配置读取失败：{loadError}</span>
            <button type="button" onClick={() => void reload()}>重试</button>
          </div>
        )}
        {loadState === 'error' && providers.length > 0 && (
          <p className="account-ai-warning" role="status">当前显示的是上次成功读取的配置，可能已过期；修改、测试和删除操作已暂停，请先重新加载。</p>
        )}

        {providers.length > 0 && (
          <div className="account-ai-provider-list">
            {providers.map((provider) => (
              <article className="account-ai-card" key={provider.provider_type}>
                <span className="account-ai-mark" aria-hidden="true">{provider.provider_type === 'openai' ? 'O' : 'D'}</span>
                <div className="account-ai-card-copy">
                  <strong>{providerNames[provider.provider_type]}</strong>
                  <small>{provider.key_configured ? 'API Key 已加密保存' : '未配置 API Key'} · {provider.model}</small>
                  {provider.last_tested_at && <small>最近测试：{new Date(provider.last_tested_at).toLocaleString()}</small>}
                </div>
                {provider.is_default ? <span className="account-ai-default">当前默认</span> : (
                  <button className="account-inline-action" type="button" disabled={!operationAvailable} onClick={() => void makeDefault(provider.provider_type)}>设为默认</button>
                )}
                <details className="account-ai-actions">
                  <summary aria-label={`${providerNames[provider.provider_type]} 操作`}>•••</summary>
                  <div>
                    <button type="button" disabled={!canEditProvider} onClick={(event) => openEditor(provider.provider_type, event.currentTarget.closest('details')?.querySelector<HTMLElement>('summary'))}>编辑配置</button>
                    <button type="button" disabled={!canTestProvider} onClick={() => void test(provider.provider_type)}>测试连接</button>
                    <button type="button" disabled={!canManageProvider} onClick={() => void remove(provider.provider_type)}>删除服务</button>
                  </div>
                </details>
              </article>
            ))}
          </div>
        )}

        {loadState === 'ready' && providers.length === 0 && <p className="account-ai-empty">尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。</p>}
        {loadState === 'ready' && storageAvailable === true && availableProviders.length === 0 && <p className="account-ai-empty">已添加所有支持的个人服务商。</p>}
      </section>

      <details className="account-ai-help">
        <summary>服务使用与数据安全说明</summary>
        <p className="account-ai-footnote">API Key 仅在服务端加密保存，不会返回到浏览器。个人服务当前用于文本对话、Notebook 答疑和智能助手。资料直读、Embedding 与联网搜索按各自服务配置运行。选择个人服务后，连接失败不会改用系统密钥；供应商侧费用由你承担。</p>
      </details>

      {error && <p className="auth-error account-popup-message" role="alert">{error}</p>}
      {notice && <p className="auth-notice account-popup-message" role="status">{notice}</p>}

      {choosing && (
        <div className="account-ai-editor-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeChooser() }}>
          <div ref={chooserRef} className="account-ai-chooser" role="dialog" aria-modal="true" aria-labelledby="account-ai-chooser-title" data-account-inner-dialog>
            <header>
              <h3 id="account-ai-chooser-title">添加服务商</h3>
              <button type="button" aria-label="关闭" onClick={() => closeChooser()}>×</button>
            </header>
            <p>选择要添加的模型服务商</p>
            <div className="account-ai-chooser-options">
              {availableProviders.map((providerType) => (
                <button key={providerType} type="button" onClick={() => openEditor(providerType)}>{providerNames[providerType]}</button>
              ))}
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div className="account-ai-editor-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeEditor() }}>
          <form ref={editorRef} className="account-ai-editor" role="dialog" aria-modal="true" aria-labelledby="account-ai-editor-title" data-account-inner-dialog onSubmit={(event) => void save(event)}>
            <header><div><h3 id="account-ai-editor-title">{providerMap.has(editing) ? '编辑服务商' : '添加服务商'}</h3><p>{providerNames[editing]} · 官方 HTTPS 服务地址由系统固定</p></div><button type="button" aria-label="关闭" disabled={busy} onClick={() => closeEditor()}>×</button></header>
            <label>服务商<input value={providerNames[editing]} readOnly /></label>
            <label>模型名称<input required maxLength={120} autoComplete="off" value={model} onChange={(event) => setModel(event.target.value)} /></label>
            <label>API Key<input type="password" autoComplete="new-password" maxLength={4096} required={!providerMap.get(editing)?.key_configured} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={providerMap.get(editing)?.key_configured ? '已配置；留空则保持原密钥' : '粘贴服务商提供的 API Key'} /></label>
            <p className="account-ai-editor-note">密钥通过当前账户的安全连接发送，服务端加密保存。保存后不会再次显示。测试连接会向供应商发送一条短请求，可能产生少量费用。</p>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <footer><button type="button" className="auth-secondary" disabled={busy} onClick={() => closeEditor()}>取消</button><button className="auth-primary" disabled={busy || !model.trim()}>{busy ? '正在保存…' : '加密保存'}</button></footer>
          </form>
        </div>
      )}
    </section>
  )
}
