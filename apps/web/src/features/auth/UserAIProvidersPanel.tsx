import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { authApi, type UserAIProvider } from './authApi'

type ProviderType = UserAIProvider['provider_type']
type ProviderLoadState = 'loading' | 'ready' | 'error'
type ProviderTestUiState =
  | 'untested'
  | 'testing'
  | 'connected'
  | 'auth_failed'
  | 'unsupported'
  | 'rate_limited'
  | 'network_unavailable'
  | 'invalid_response'
  | 'provider_error'

const supportedProviders = ['openai', 'deepseek'] as const
const providerNames: Record<ProviderType, string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
}
const suggestedModels: Record<ProviderType, string> = {
  openai: 'gpt-4.1-mini',
  deepseek: 'deepseek-chat',
}
const testStatusLabels: Record<ProviderTestUiState, string> = {
  untested: '未测试',
  testing: '测试中…',
  connected: '连接成功',
  auth_failed: '认证失败',
  unsupported: '模型或请求不受支持',
  rate_limited: '限流',
  network_unavailable: '网络不可用',
  invalid_response: '响应格式无效',
  provider_error: '其他供应商错误',
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试。'
}

function mapTestStatus(status: string): ProviderTestUiState {
  if (status === 'connected') return 'connected'
  if (status === 'invalid_key') return 'auth_failed'
  if (status === 'model_or_request_unsupported') return 'unsupported'
  if (status === 'rate_limited') return 'rate_limited'
  if (status === 'network_unavailable') return 'network_unavailable'
  if (status === 'invalid_response') return 'invalid_response'
  return 'provider_error'
}

export function UserAIProvidersPanel({ onDraftStateChange }: {
  onDraftStateChange?: (dirty: boolean, saving: boolean) => void
} = {}) {
  const [providers, setProviders] = useState<UserAIProvider[]>([])
  const [storageAvailable, setStorageAvailable] = useState<boolean | null>(null)
  const [systemAvailable, setSystemAvailable] = useState<boolean | null>(null)
  const [loadState, setLoadState] = useState<ProviderLoadState>('loading')
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<ProviderType | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [model, setModel] = useState('')
  const [initialModel, setInitialModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [makeDefaultOnSave, setMakeDefaultOnSave] = useState(false)
  const [initialMakeDefault, setInitialMakeDefault] = useState(false)
  const [testStates, setTestStates] = useState<Partial<Record<ProviderType, ProviderTestUiState>>>({})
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
  const isNewEditor = Boolean(editing && !providerMap.has(editing))
  const editorDirty = Boolean(editing) && (
    model !== initialModel
    || apiKey.trim().length > 0
    || (isNewEditor && makeDefaultOnSave !== initialMakeDefault)
  )
  const currentDefault = providers.find((item) => item.is_default)
  const systemUsable = systemAvailable === true
  const systemIsDefault = configurationReady && systemUsable && !currentDefault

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
      // 旧服务端未返回该字段时按“有系统服务”处理；真实部署由后端给出布尔值。
      setSystemAvailable(result.system_provider_available !== false)
      setProviders(result.providers)
      const present = new Set(result.providers.map((item) => item.provider_type))
      setTestStates((previous) => {
        const next: Partial<Record<ProviderType, ProviderTestUiState>> = {}
        for (const [providerType, state] of Object.entries(previous)) {
          if (present.has(providerType as ProviderType)) next[providerType as ProviderType] = state
        }
        return next
      })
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
    const defaultOnSave = existing ? existing.is_default : (!systemUsable && !currentDefault)
    setEditing(providerType)
    setChoosing(false)
    setModel(nextModel)
    setInitialModel(nextModel)
    setApiKey('')
    setMakeDefaultOnSave(defaultOnSave)
    setInitialMakeDefault(defaultOnSave)
    setError('')
    setNotice('')
  }

  function closeEditor() {
    if (busy) return
    if (
      (model !== initialModel
        || apiKey.trim()
        || (isNewEditor && makeDefaultOnSave !== initialMakeDefault))
      && !window.confirm('配置尚未保存，确定放弃修改吗？')
    ) return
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
  }, [dialogOpen, editing, choosing, busy, model, initialModel, apiKey, makeDefaultOnSave, initialMakeDefault])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || !operationAvailable || !storageReady) return
    const providerType = editing
    const current = providerMap.get(providerType)
    if (!current?.key_configured && !apiKey.trim()) {
      setError('请填写 API Key。保存后不会再次显示。')
      return
    }
    const isNew = !current
    const requestedDefault = current ? current.is_default : makeDefaultOnSave
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await authApi.saveAIProvider(providerType, {
        model: model.trim(),
        apiKey: apiKey.trim() || undefined,
        isDefault: requestedDefault,
      })
      setApiKey('')
      setEditing(null)
      const requiresRetest = isNew
        || !current
        || model.trim() !== current.model
        || apiKey.trim().length > 0
      setTestStates((previous) => ({
        ...previous,
        [providerType]: requiresRetest ? 'untested' : (previous[providerType] ?? 'untested'),
      }))
      await reload()
      const savedAsDefault = saved?.is_default ?? requestedDefault
      if (isNew) {
        setNotice(
          savedAsDefault
            ? `${providerNames[providerType]} 配置已保存，并设为当前默认服务。`
            : `${providerNames[providerType]} 配置已保存，当前默认服务保持不变。`,
        )
      } else {
        setNotice(`${providerNames[providerType]} 配置已更新。`)
      }
      restoreFocus()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function makeDefault(providerType: ProviderType | null) {
    if (!configurationReady || busy) return
    if (providerType === null && !systemUsable) {
      setError('系统默认服务在当前部署中未配置，无法切换。')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.makeDefaultAIProvider(providerType)
      await reload()
      setNotice(providerType ? `${providerNames[providerType]} 已设为默认模型服务。` : '已切换为 NoteBuddy 系统默认服务。')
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
    setTestStates((previous) => ({ ...previous, [providerType]: 'testing' }))
    try {
      const result = await authApi.testAIProvider(providerType)
      const nextStatus = mapTestStatus(result.status)
      setTestStates((previous) => ({ ...previous, [providerType]: nextStatus }))
      setNotice(`${providerNames[providerType]} 连接测试：${testStatusLabels[nextStatus]}`)
      await reload()
    } catch (reason) {
      const status = (reason as { status?: number } | null)?.status === 429 ? 'rate_limited' : 'provider_error'
      setTestStates((previous) => ({ ...previous, [providerType]: status }))
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function remove(providerType: ProviderType) {
    if (!configurationReady || busy) return
    const isDefault = providerMap.get(providerType)?.is_default ?? false
    const message = isDefault
      ? (systemUsable
        ? `删除 ${providerNames[providerType]} 配置？删除后将使用 NoteBuddy 系统默认服务。`
        : `删除 ${providerNames[providerType]} 配置？删除后将使用 NoteBuddy 系统默认服务；但系统默认服务在当前部署中未配置，AI 功能可能不可用。`)
      : `删除 ${providerNames[providerType]} 配置？当前默认服务保持不变。`
    if (!window.confirm(message)) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.deleteAIProvider(providerType)
      await reload()
      setTestStates((previous) => {
        const next = { ...previous }
        delete next[providerType]
        return next
      })
      setNotice(
        isDefault
          ? `${providerNames[providerType]} 配置已删除，已重新读取当前默认服务状态。`
          : `${providerNames[providerType]} 配置已删除，当前默认服务未改变。`,
      )
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const activeServiceSummary = !configurationReady
    ? (loadState === 'loading' ? '正在读取当前模型服务…' : '当前模型服务状态未知')
    : currentDefault
      ? `${providerNames[currentDefault.provider_type]}（${currentDefault.model}）`
      : systemUsable
        ? 'NoteBuddy 默认服务'
        : '暂无可用默认服务'

  const unavailableStorageNotice = !credentialUnavailable
    ? null
    : currentDefault
      ? (systemUsable
        ? '此环境暂未开放个人 API Key 加密保存；已保存的个人服务可能暂时无法使用，你可以切换到 NoteBuddy 默认服务。'
        : '此环境暂未开放个人 API Key 加密保存，且系统默认服务不可用；已保存的个人服务可能暂时无法使用，请联系管理员。')
      : systemUsable
        ? '当前可以使用系统提供的 AI 服务。此环境暂未开放个人 API Key 配置。'
        : '当前环境暂未提供可用的 AI 服务，请联系管理员。'

  const emptyPersonalNotice = !(configurationReady && providers.length === 0 && storageReady)
    ? null
    : systemUsable
      ? '尚未添加个人服务商。当前使用系统默认服务，也可以添加自己的 API Key。'
      : '当前没有可用的默认服务，请添加个人 API Key 后使用 AI 功能。'

  return (
    <section className="account-ai-panel" aria-label="AI 模型服务">
      <p className="account-ai-state" role="status">当前使用的服务：{activeServiceSummary}</p>

      <section className="account-ai-system" aria-labelledby="account-ai-system-title">
        <h3 id="account-ai-system-title">系统默认服务</h3>
        <article className="account-ai-card account-ai-managed">
          <span className="account-ai-mark" aria-hidden="true">N</span>
          <div className="account-ai-card-copy">
            <strong>NoteBuddy 默认服务</strong>
            <small>
              {systemAvailable === false
                ? '系统服务未配置（取决于部署环境）'
                : '系统托管 · 无需配置 API Key'}
            </small>
          </div>
          {loadState === 'ready'
            ? (systemAvailable === false
              ? <span className="account-ai-unavailable">当前不可用</span>
              : (systemIsDefault
                ? <span className="account-ai-default">当前默认</span>
                : <button className="account-inline-action" type="button" disabled={!operationAvailable} onClick={() => void makeDefault(null)}>切换为默认服务</button>))
            : <span className="account-ai-state">{loadState === 'loading' ? '正在读取默认服务…' : '默认服务状态未知'}</span>}
        </article>
        {configurationReady && !systemUsable && !currentDefault && storageReady && (
          <p className="account-ai-warning" role="status">系统默认服务当前未配置，且没有设置个人默认服务；AI 功能暂时不可用。</p>
        )}
      </section>

      <section className="account-ai-personal" aria-labelledby="account-ai-personal-title">
        <header className="account-ai-section-header">
          <h3 id="account-ai-personal-title" ref={personalHeadingRef} tabIndex={-1}>个人 API Key</h3>
          <button ref={addButtonRef} className="account-ai-add" type="button" disabled={!canAddProvider} onClick={(event) => beginAdd(event.currentTarget)}>添加服务商</button>
        </header>

        {unavailableStorageNotice && <p className="account-ai-warning" role="status">{unavailableStorageNotice}</p>}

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
            {providers.map((provider) => {
              const explicitTestState = testStates[provider.provider_type]
              const testState = explicitTestState ?? (provider.last_tested_at ? null : 'untested')
              return (
                <article className="account-ai-card" key={provider.provider_type}>
                  <span className="account-ai-mark" aria-hidden="true">{provider.provider_type === 'openai' ? 'O' : 'D'}</span>
                  <div className="account-ai-card-copy">
                    <strong>{providerNames[provider.provider_type]}</strong>
                    <small className="account-ai-card-meta">
                      <span>{provider.key_configured ? 'API Key 已加密保存' : '未配置 API Key'}</span>
                      <span aria-hidden="true"> · </span>
                      <span className="account-ai-model">{provider.model}</span>
                    </small>
                    {provider.last_tested_at && <small>最近测试：{new Date(provider.last_tested_at).toLocaleString()}</small>}
                    {testState && (
                      <small className={`account-ai-test-status account-ai-test-${testState}`} role="status">
                        {testStatusLabels[testState]}
                      </small>
                    )}
                  </div>
                  {provider.is_default ? <span className="account-ai-default">当前默认</span> : (
                    <button className="account-inline-action" type="button" disabled={!operationAvailable} onClick={() => void makeDefault(provider.provider_type)}>设为默认</button>
                  )}
                  <details className="account-ai-actions">
                    <summary aria-label={`${providerNames[provider.provider_type]} 操作`}>
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <circle cx="3.2" cy="8" r="1.35" />
                        <circle cx="8" cy="8" r="1.35" />
                        <circle cx="12.8" cy="8" r="1.35" />
                      </svg>
                    </summary>
                    <div>
                      <button type="button" disabled={!canEditProvider} onClick={(event) => openEditor(provider.provider_type, event.currentTarget.closest('details')?.querySelector<HTMLElement>('summary'))}>编辑配置</button>
                      <button type="button" disabled={!canTestProvider} onClick={() => void test(provider.provider_type)}>测试连接</button>
                      <button type="button" disabled={!canManageProvider} onClick={() => void remove(provider.provider_type)}>删除服务</button>
                      <small className="account-ai-test-hint">测试会发送一条短请求，可能产生少量供应商费用。</small>
                    </div>
                  </details>
                </article>
              )
            })}
          </div>
        )}

        {emptyPersonalNotice && <p className="account-ai-empty">{emptyPersonalNotice}</p>}
        {loadState === 'ready' && storageAvailable === true && availableProviders.length === 0 && <p className="account-ai-empty">已添加所有支持的个人服务商。</p>}
      </section>

      <details className="account-ai-help">
        <summary>服务使用与数据安全说明</summary>
        <p className="account-ai-footnote">个人默认服务用于课程文本对话、Notebook 答疑、智能助手、AI 画布、Notebook 正文生成、会话标题、选区修订、测验判定和知识森林关系生成。资料直读/解析、培养方案导入、Embedding 与联网搜索继续使用部署配置的系统 Provider。个人 API Key 仅在服务端加密保存，不会返回到浏览器；供应商侧费用由你承担。连接测试会向供应商发送一条短请求，可能产生实际费用，并按服务商独立限频。系统默认服务与个人配置相互独立；选择个人服务后，个人凭据失败不会改用系统密钥。系统默认服务是否可用取决于实际部署配置。</p>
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
            <label>API Key<input type="password" autoComplete="new-password" spellCheck={false} maxLength={4096} required={!providerMap.get(editing)?.key_configured} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={providerMap.get(editing)?.key_configured ? '已配置；留空则保持原密钥' : '粘贴服务商提供的 API Key'} /></label>
            {isNewEditor && (
              <label className="account-ai-checkbox">
                <input type="checkbox" checked={makeDefaultOnSave} onChange={(event) => setMakeDefaultOnSave(event.target.checked)} />
                <span>保存后设为默认服务</span>
              </label>
            )}
            <p className="account-ai-editor-note">密钥将由服务端加密保存，保存后无法查看原文。使用个人模型产生的费用由对应服务商收取；测试连接会向供应商发送一条短请求，可能产生少量费用。</p>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <footer><button type="button" className="auth-secondary" disabled={busy} onClick={() => closeEditor()}>取消</button><button className="auth-primary" disabled={busy || !model.trim()}>{busy ? '正在保存…' : '加密保存'}</button></footer>
          </form>
        </div>
      )}
    </section>
  )
}
