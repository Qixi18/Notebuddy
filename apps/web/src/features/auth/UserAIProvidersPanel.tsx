import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { authApi, type UserAIProvider } from './authApi'

const providerNames: Record<UserAIProvider['provider_type'], string> = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
}
const suggestedModels: Record<UserAIProvider['provider_type'], string> = {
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

export function UserAIProvidersPanel() {
  const [providers, setProviders] = useState<UserAIProvider[]>([])
  const [storageAvailable, setStorageAvailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const [editing, setEditing] = useState<UserAIProvider['provider_type'] | null>(null)
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [providerChoice, setProviderChoice] = useState<UserAIProvider['provider_type']>('openai')

  const providerMap = useMemo(() => new Map(providers.map((item) => [item.provider_type, item])), [providers])

  async function reload() {
    setLoading(true)
    try {
      const result = await authApi.aiProviders()
      setStorageAvailable(result.credential_storage_available)
      setProviders(result.providers)
      setError('')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void reload() }, [])

  function openEditor(providerType: UserAIProvider['provider_type']) {
    const existing = providerMap.get(providerType)
    setEditing(providerType)
    setModel(existing?.model ?? suggestedModels[providerType])
    setApiKey('')
    setError('')
    setNotice('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || busy) return
    const current = providerMap.get(editing)
    if (!current?.key_configured && !apiKey.trim()) {
      setError('请填写 API Key。保存后不会再次显示。')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await authApi.saveAIProvider(editing, { model: model.trim(), apiKey: apiKey.trim() || undefined, isDefault: current?.is_default ?? true })
      setApiKey('')
      setEditing(null)
      await reload()
      setNotice(`${providerNames[editing]} 配置已加密保存。`)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function makeDefault(providerType: UserAIProvider['provider_type'] | null) {
    if (busy) return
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

  async function test(providerType: UserAIProvider['provider_type']) {
    if (busy) return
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

  async function remove(providerType: UserAIProvider['provider_type']) {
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
      <div className="account-ai-heading">
        <div>
          <p>选择 Notebuddy 文本生成使用的服务</p>
          <small>API Key 仅在服务端加密保存，不会返回到浏览器。</small>
        </div>
        <label className="account-ai-add-control"><span>添加</span><select aria-label="选择要添加的模型服务商" value={providerChoice} disabled={!storageAvailable || loading || busy} onChange={(event) => setProviderChoice(event.target.value as UserAIProvider['provider_type'])}><option value="openai" disabled={providerMap.has('openai')}>OpenAI{providerMap.has('openai') ? '（已添加）' : ''}</option><option value="deepseek" disabled={providerMap.has('deepseek')}>DeepSeek{providerMap.has('deepseek') ? '（已添加）' : ''}</option></select><button className="account-ai-add" type="button" disabled={!storageAvailable || loading || busy || providerMap.has(providerChoice)} onClick={() => openEditor(providerChoice)}>添加服务商</button></label>
      </div>

      {!storageAvailable && !loading && <p className="account-ai-warning" role="status">服务端尚未配置独立的凭据加密密钥，个人 API Key 暂不能保存。现有账户设置不受影响。</p>}

      <article className="account-ai-card account-ai-managed">
        <span className="account-ai-mark" aria-hidden="true">N</span>
        <div className="account-ai-card-copy">
          <strong>Notebuddy 默认服务</strong>
          <small>系统托管 · 无需配置 API Key</small>
        </div>
        {!providers.some((item) => item.is_default) ? <span className="account-ai-default">当前默认</span> : <button className="account-inline-action" type="button" disabled={busy} onClick={() => void makeDefault(null)}>切换为默认服务</button>}
      </article>

      {loading ? <p className="account-ai-state">正在读取服务配置…</p> : providers.length === 0 ? (
        <p className="account-ai-empty">尚未添加个人服务商。你可以继续使用 Notebuddy 默认服务。</p>
      ) : (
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
                <button className="account-inline-action" type="button" disabled={busy} onClick={() => void makeDefault(provider.provider_type)}>设为默认</button>
              )}
              <details className="account-ai-actions">
                <summary aria-label={`${providerNames[provider.provider_type]} 操作`}>•••</summary>
                <div>
                  <button type="button" disabled={busy} onClick={() => openEditor(provider.provider_type)}>编辑配置</button>
                  <button type="button" disabled={busy} onClick={() => void test(provider.provider_type)}>测试连接</button>
                  <button type="button" disabled={busy} onClick={() => void remove(provider.provider_type)}>删除服务</button>
                </div>
              </details>
            </article>
          ))}
        </div>
      )}

      <p className="account-ai-footnote">个人服务当前用于文本对话、Notebook 答疑和智能助手。资料直读、Embedding 与联网搜索按各自服务配置运行。选择个人服务后，连接失败不会改用系统密钥；供应商侧费用由你承担。</p>
      {error && <p className="auth-error account-popup-message" role="alert">{error}</p>}
      {notice && <p className="auth-notice account-popup-message" role="status">{notice}</p>}

      {editing && (
        <div className="account-ai-editor-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setEditing(null) }}>
          <form className="account-ai-editor" role="dialog" aria-modal="true" aria-labelledby="account-ai-editor-title" onSubmit={(event) => void save(event)}>
            <header><div><h3 id="account-ai-editor-title">{providerMap.has(editing) ? '编辑服务商' : '添加服务商'}</h3><p>{providerNames[editing]} · 官方 HTTPS 服务地址由系统固定</p></div><button type="button" aria-label="关闭" disabled={busy} onClick={() => setEditing(null)}>×</button></header>
            <label>服务商<input value={providerNames[editing]} readOnly /></label>
            <label>模型名称<input required maxLength={120} autoComplete="off" value={model} onChange={(event) => setModel(event.target.value)} /></label>
            <label>API Key<input type="password" autoComplete="new-password" maxLength={4096} required={!providerMap.get(editing)?.key_configured} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder={providerMap.get(editing)?.key_configured ? '已配置；留空则保持原密钥' : '粘贴服务商提供的 API Key'} /></label>
            <p className="account-ai-editor-note">密钥通过当前账户的安全连接发送，服务端加密保存。保存后不会再次显示。测试连接会向供应商发送一条短请求，可能产生少量费用。</p>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <footer><button type="button" className="auth-secondary" disabled={busy} onClick={() => setEditing(null)}>取消</button><button className="auth-primary" disabled={busy || !model.trim()}>{busy ? '正在保存…' : '加密保存'}</button></footer>
          </form>
        </div>
      )}
    </section>
  )
}
