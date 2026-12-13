import { useEffect } from 'react'

import { useSettingsDraft } from './useSettingsDraft'
import { SIDEBAR_QUOTE_MAX_LENGTH } from '../features/navigation/sidebarQuote'

type SettingsPanelProps = {
  onClose: () => void
  embedded?: boolean
  onDraftStateChange?: (dirty: boolean, saving: boolean) => void
  onCloseAccount?: () => void
  backLabel?: string
  accountError?: string
  accountNotice?: string
}

function connectionLabel(status: string | undefined): string {
  switch (status) {
    case 'connected': return '连接成功'
    case 'authentication_failed': return '认证失败（Key 无效）'
    case 'rate_limited': return '触发限流，请稍后再试'
    case 'timeout': return '连接超时'
    case 'unavailable': return '服务不可达'
    case 'configured_untested': return '已保存，尚未验证'
    case 'unconfigured': return '未配置 Key，无法测试'
    default: return status ?? '未知状态'
  }
}

function isFailure(status: string | undefined): boolean {
  return status === 'authentication_failed' || status === 'rate_limited'
    || status === 'timeout' || status === 'unavailable'
}

/** 设置面板：展示脱敏状态 + 写入白名单内的安全配置项。 */
export function SettingsPanel({ onClose, embedded = false, onDraftStateChange, onCloseAccount, backLabel = '返回上一页', accountError, accountNotice }: SettingsPanelProps) {
  const {
    status, draft, secrets, token, setToken, loading, saving, testing, testResults,
    error, setError, notice, forbidden, changeCount, secretTouched,
    handleSave, handleTest, update, updateSecret,
    sidebarQuote, setSidebarQuote,
  } = useSettingsDraft()

  useEffect(() => { onDraftStateChange?.(changeCount > 0, saving) }, [changeCount, saving, onDraftStateChange])

  function requestClose() {
    if (saving) return
    if (changeCount > 0 && !window.confirm('设置尚未保存，确定放弃修改吗？')) return
    onClose()
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') requestClose()
    }
    if (embedded) return
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, embedded, changeCount, saving])

  return (
    <div className={embedded ? "settings-embedded" : "settings-backdrop"} onClick={embedded ? undefined : requestClose} role="presentation">
      <aside
        className={embedded ? "settings-panel settings-panel-embedded" : "settings-panel"}
        onClick={(event) => event.stopPropagation()}
        role={embedded ? undefined : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-label="设置"
      >
        <header className="settings-header">
          {embedded && <button className="account-detail-back" type="button" onClick={onClose} aria-label={backLabel}>‹</button>}
          <h3 tabIndex={embedded ? -1 : undefined}>应用设置</h3>
          <button className="settings-close" onClick={embedded ? onCloseAccount : requestClose} aria-label={embedded ? '关闭账户设置' : '关闭设置'}>×</button>
        </header>

        <div className="settings-body">
          {accountError && <p className="auth-error account-popup-message" role="alert">{accountError}</p>}
          {accountNotice && <p className="auth-notice account-popup-message" role="status">{accountNotice}</p>}
          {loading && <div className="muted-block">正在读取配置…</div>}

          {forbidden && <p className="settings-permission-note">当前账户可使用下方的个性化设置。</p>}
          {error && (
            <div className="alert settings-alert" role="alert">
              <span>{error}</span>
              <button onClick={() => setError(undefined)}>关闭</button>
            </div>
          )}
          {notice && <div className="settings-notice">{notice}</div>}

          {status && draft && (
            <section className="settings-section">
              <div className="settings-section-heading">
                <span>DeepSeek</span>
                <small>{status.deepseek.configured ? '已配置' : '未配置'}</small>
              </div>
              <label className="field">
                <span>DeepSeek 服务地址</span>
                <input
                  value={draft.DEEPSEEK_BASE_URL}
                  onChange={(event) => update('DEEPSEEK_BASE_URL', event.target.value)}
                  placeholder="https://api.deepseek.com"
                />
              </label>
              <label className="field">
                <span>DeepSeek 模型</span>
                <input
                  value={draft.DEEPSEEK_MODEL}
                  onChange={(event) => update('DEEPSEEK_MODEL', event.target.value)}
                  placeholder="deepseek-flash"
                />
              </label>
              <p className="field-hint">上传的原文件由 DeepSeek 读取，需要官方地址、deepseek-flash 和 API Key。</p>
              {(draft.DEEPSEEK_MODEL !== 'deepseek-flash'
                || !['https://api.deepseek.com', 'https://api.deepseek.com/v1'].includes(draft.DEEPSEEK_BASE_URL.replace(/\/+$/, ''))) &&
                <button className="secondary-button" type="button" onClick={() => {
                  update('DEEPSEEK_BASE_URL', 'https://api.deepseek.com')
                  update('DEEPSEEK_MODEL', 'deepseek-flash')
                }}>填入课件读取配置</button>}
              <label className="field">
                <span>请求超时（秒）</span>
                <input
                  value={draft.DEEPSEEK_TIMEOUT_SECONDS}
                  onChange={(event) => update('DEEPSEEK_TIMEOUT_SECONDS', event.target.value)}
                  placeholder="60"
                  inputMode="decimal"
                />
              </label>
              <label className="field">
                <span>
                  DeepSeek API Key
                  {status.deepseek.masked_key && (
                    <em className="field-existing">当前：{status.deepseek.masked_key}</em>
                  )}
                </span>
                <input
                  type="password"
                  value={secrets.DEEPSEEK_API_KEY}
                  onChange={(event) => updateSecret('DEEPSEEK_API_KEY', event.target.value)}
                  placeholder="留空表示不修改"
                  autoComplete="new-password"
                  spellCheck={false}
                />
              </label>
              <div className="field actions-row">
                <button
                  className="secondary-button"
                  type="button"
                  disabled={testing !== null}
                  onClick={() => void handleTest('deepseek')}
                >
                  {testing === 'deepseek' ? '测试中…' : '测试连接'}
                </button>
                {testResults.deepseek && (
                  <em className={isFailure(testResults.deepseek.status) ? 'field-existing test-bad' : 'field-existing'}>
                    测试结果：{testResults.deepseek.message ?? connectionLabel(testResults.deepseek.status)}
                  </em>
                )}
              </div>
              {status.limits.secret_write_enabled && status.limits.token_required && (
                <label className="field">
                  <span>设置口令（保存密钥时需要）</span>
                  <input
                    type="password"
                    value={token}
                    onChange={(event) => setToken(event.target.value)}
                    autoComplete="off"
                  />
                </label>
              )}
            </section>
          )}

          <section className="settings-section">
            <div className="settings-section-heading"><span>个性化</span><small>保存到当前浏览器</small></div>
            <label className="field">
              <span>侧边栏寄语</span>
              <textarea
                value={sidebarQuote}
                onChange={(event) => setSidebarQuote(event.target.value)}
                maxLength={SIDEBAR_QUOTE_MAX_LENGTH}
                rows={3}
                disabled={saving}
                aria-describedby="sidebar-quote-hint"
              />
            </label>
            <p className="field-hint" id="sidebar-quote-hint">最多 {SIDEBAR_QUOTE_MAX_LENGTH} 个字符。留空恢复默认寄语。</p>
          </section>

          {status && draft && (
            <details className="settings-details">
              <summary>高级设置</summary>
              {status.budget?.enabled === true && <section className="settings-section">
                <div className="settings-section-heading"><span>费用估算（可选）</span><small>不影响资料处理</small></div>
                <p className="field-hint">未填写价格、汇率过期或供应商未返回用量时，仍正常读取和生成笔记；无法确定的费用只保留为未知记录。</p>
                <p className="field-hint">图片与文本共用主模型价格。请按供应商公开价格填写 USD / 百万 Token，并设置每张图片的计价 Token 上界；未填写时采用保守上界 100000。共享请求会为每个相关文件分别预留整次费用。</p>
                <div className="settings-status-note">文本价格：{status.budget?.text?.ready ? `已配置 · ${status.budget?.text?.tariff_version}` : `未就绪 · ${status.budget?.text?.reason ?? '请补齐价格信息'}`}</div>
                {([
                  ['DEEPSEEK_INPUT_COST_PER_MILLION', '主模型输入价（USD / 百万 Token）'],
                  ['DEEPSEEK_OUTPUT_COST_PER_MILLION', '主模型输出价（USD / 百万 Token）'],
                  ['DEEPSEEK_PRICE_VERSION', '主模型价格版本'],
                  ['DEEPSEEK_PRICE_SOURCE', '主模型价格来源 URL'],
                  ['NOTEBOOK_VISION_MAX_IMAGE_TOKENS', '每张图片最大计价 Token'],
                  ['NOTEBOOK_BUDGET_USD_CNY_RATE', 'USD/CNY 汇率快照'],
                  ['NOTEBOOK_BUDGET_FX_RATE_SOURCE', '汇率来源 URL'],
                  ['NOTEBOOK_BUDGET_FX_RATE_AS_OF', '汇率日期（YYYY-MM-DD）'],
                  ['NOTEBOOK_BUDGET_FX_BUFFER_PERCENT', '汇率安全缓冲百分比'],
                ] as const).map(([key, label]) => <label className="field" key={key}>
                  <span>{label}</span>
                  <input value={draft[key]} onChange={event => update(key, event.target.value)} disabled={saving}
                    inputMode={key.includes('COST') || key.includes('RATE') || key.includes('TOKENS') || key.includes('BUFFER') ? 'decimal' : undefined} />
                </label>)}
              </section>}

              <section className="settings-section">
                <div className="settings-section-heading">
                  <span>语义检索（可选）</span>
                  <small>{status.embedding.configured ? '已配置' : '当前仅关键词检索'}</small>
                </div>
                <label className="field">
                  <span>Embedding 服务地址</span>
                  <input
                    value={draft.EMBEDDING_BASE_URL}
                    onChange={(event) => update('EMBEDDING_BASE_URL', event.target.value)}
                    placeholder="留空则使用关键词检索"
                  />
                </label>
                <label className="field">
                  <span>Embedding 模型</span>
                  <input
                    value={draft.EMBEDDING_MODEL}
                    onChange={(event) => update('EMBEDDING_MODEL', event.target.value)}
                    placeholder="例如 text-embedding-3-small"
                  />
                </label>
                <label className="field">
                  <span>
                    Embedding API Key
                    {status.embedding.masked_key && (
                      <em className="field-existing">当前：{status.embedding.masked_key}</em>
                    )}
                  </span>
                  <input
                    type="password"
                    value={secrets.EMBEDDING_API_KEY}
                    onChange={(event) => updateSecret('EMBEDDING_API_KEY', event.target.value)}
                    placeholder="留空表示不修改"
                    autoComplete="new-password"
                    spellCheck={false}
                  />
                </label>
                <div className="field actions-row">
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={testing !== null}
                    onClick={() => void handleTest('embedding')}
                  >
                    {testing === 'embedding' ? '测试中…' : '测试连接'}
                  </button>
                  {testResults.embedding && (
                    <em className={isFailure(testResults.embedding.status) ? 'field-existing test-bad' : 'field-existing'}>
                      测试结果：{testResults.embedding.message ?? connectionLabel(testResults.embedding.status)}
                    </em>
                  )}
                </div>
                <p className="field-hint">
                  三项（地址 / 密钥 / 模型）齐全后语义检索才会生效，否则自动回退为关键词检索。
                </p>
              </section>

              <section className="settings-section">
                <div className="settings-section-heading">
                  <span>本地存储</span>
                </div>
                <label className="field">
                  <span>数据目录</span>
                  <input value={status.storage.data_dir} readOnly />
                </label>
                <label className="field">
                  <span>单文件上传上限（MB）</span>
                  <input
                    value={draft.NOTEBOOK_MAX_UPLOAD_MB}
                    onChange={(event) => update('NOTEBOOK_MAX_UPLOAD_MB', event.target.value)}
                    placeholder="200"
                    inputMode="numeric"
                  />
                </label>
                <label className="field">
                  <span>支持格式</span>
                  <input value={status.limits.allowed_extensions.join('、')} readOnly />
                </label>
              </section>

              <section className="settings-section">
                <div className="settings-section-heading">
                  <span>安全策略</span>
                </div>
                <div className="policy-list">
                  <div>
                    <span className={`policy-dot ${status.limits.secret_write_enabled ? 'dot-on' : 'dot-off'}`} />
                    密钥写入：{status.limits.secret_write_enabled ? '已允许' : '已禁用'}
                  </div>
                  <div>
                    <span className={`policy-dot ${status.limits.token_required ? 'dot-on' : 'dot-off'}`} />
                    设置口令：{status.limits.token_required ? '已配置' : '未配置'}
                  </div>
                  <div>
                    <span className="policy-dot dot-on" />
                    配置文件：{status.source.env_exists ? status.source.env_path : '尚未创建 .env'}
                  </div>
                </div>
                {!status.limits.secret_write_enabled && (
                  <p className="field-hint">
                    在 .env 中设置 NOTEBOOK_ALLOW_SECRET_WRITE=true 后重启后端，即可在这里保存密钥。
                  </p>
                )}
              </section>
            </details>
          )}
        </div>

        <footer className="settings-footer">
          <span className="settings-dirty">
            {changeCount > 0
              ? `${changeCount} 项待保存${secretTouched.length > 0 ? '（含密钥）' : ''}`
              : '暂无改动'}
          </span>
          <div>
            <button className="ghost-button" onClick={onClose} disabled={saving}>取消</button>
            <button
              className="primary-button"
              onClick={() => void handleSave()}
              disabled={saving || changeCount === 0}
            >
              {saving ? '保存中…' : '保存配置'}
            </button>
          </div>
        </footer>
      </aside>
    </div>
  )
}
