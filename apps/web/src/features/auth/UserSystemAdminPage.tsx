import { useCallback, useEffect, useState, type FormEvent } from 'react'

import { ApiError, request } from '../../api/http'

type Policy = {
  allow_anonymous: boolean
  anonymous_retention_days: number
  anonymous_daily_ai_calls: number
  anonymous_storage_bytes: number
  registered_daily_ai_calls: number
  registered_storage_bytes: number
  global_worker_concurrency: number
  per_principal_worker_concurrency: number
}
type Principal = {
  id: string; kind: string; status: string; role: 'user' | 'admin'; status_version: number
  display_name: string | null; created_at: string; last_seen_at: string
}
type Deletion = { id: string; principal_id: string; status: string; error_code: string | null; created_at: string; updated_at: string }
type Claim = { id: string; source_owner_id: string; target_owner_id: string; status: string; error_code: string | null; created_at: string; updated_at: string; completed_at: string | null }

const endpoint = '/api/v1/admin/user-system'
const defaultPolicy: Policy = {
  allow_anonymous: false, anonymous_retention_days: 90, anonymous_daily_ai_calls: 50,
  anonymous_storage_bytes: 536870912, registered_daily_ai_calls: 500, registered_storage_bytes: 10737418240,
  global_worker_concurrency: 8, per_principal_worker_concurrency: 2,
}
type NumericPolicyKey = Exclude<keyof Policy, 'allow_anonymous'>
const errorText = (error: unknown) => error instanceof ApiError && error.status === 403
  ? '当前账户没有管理员权限。'
  : error instanceof Error ? error.message : '读取失败，请稍后重试。'

export function UserSystemAdminPage() {
  const [policy, setPolicy] = useState<Policy>(defaultPolicy)
  const [principals, setPrincipals] = useState<Principal[]>([])
  const [deletions, setDeletions] = useState<Deletion[]>([])
  const [claims, setClaims] = useState<Claim[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [available, setAvailable] = useState(true)

  const refresh = useCallback(async () => {
    setError('')
    try {
      const [nextPolicy, nextPrincipals, nextDeletions, nextClaims] = await Promise.all([
        request<Policy>(`${endpoint}/policy`),
        request<Principal[]>(`${endpoint}/principals?limit=500`),
        request<Deletion[]>(`${endpoint}/deletions`),
        request<Claim[]>(`${endpoint}/claims`),
      ])
      setPolicy(nextPolicy); setPrincipals(nextPrincipals); setDeletions(nextDeletions); setClaims(nextClaims)
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) setAvailable(false)
      else setError(errorText(reason))
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  async function savePolicy(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const next = await request<Policy>(`${endpoint}/policy`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(policy),
      })
      setPolicy(next); setNotice('用户系统策略已保存。')
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  async function changeRole(principal: Principal, role: 'user' | 'admin') {
    setBusy(true); setError(''); setNotice('')
    try {
      await request<void>(`${endpoint}/principals/${encodeURIComponent(principal.id)}/role`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role }),
      })
      await refresh(); setNotice('角色已更新。')
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  async function deletionAction(row: Deletion, action: 'retry' | 'restore') {
    setBusy(true); setError(''); setNotice('')
    try {
      await request<Deletion>(`${endpoint}/deletions/${encodeURIComponent(row.id)}/${action}`, { method: 'POST' })
      await refresh(); setNotice(action === 'retry' ? '注销请求已重新排队。' : '账户已恢复为可用状态。')
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  async function retryClaim(row: Claim) {
    setBusy(true); setError(''); setNotice('')
    try {
      await request<Claim>(`${endpoint}/claims/${encodeURIComponent(row.id)}/retry`, { method: 'POST' })
      await refresh(); setNotice('认领请求已重新排队，系统会重新检查资源清单。')
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }

  const setNumber = (key: NumericPolicyKey, value: string) => setPolicy((current) => ({ ...current, [key]: Number(value) }))

  if (!available) return <main className="account-page"><section className="auth-card"><h1>管理功能未启用</h1><p>当前环境未开放用户系统管理页面。</p></section></main>

  return <main className="account-page user-system-admin">
    <header><p className="auth-brand">NoteBuddy / 管理</p><h1>用户系统管理</h1><p className="auth-subtitle">管理账户策略、主体角色和待处理生命周期请求。所有变更由 Backend 管理员权限再次校验。</p></header>
    {error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="auth-notice" role="status">{notice}</p>}
    <section className="auth-card"><h2>账户与 Worker 策略</h2><form className="auth-form user-system-policy" onSubmit={(event) => void savePolicy(event)}>
      <label className="user-system-toggle"><input type="checkbox" checked={policy.allow_anonymous} onChange={(event) => setPolicy((current) => ({ ...current, allow_anonymous: event.target.checked }))} />开放匿名账户创建</label>
      <label>访客账户保留天数<input type="number" min="1" max="3650" value={policy.anonymous_retention_days} onChange={(event) => setNumber('anonymous_retention_days', event.target.value)} /></label>
      <label>访客每日 AI 调用<input type="number" min="0" value={policy.anonymous_daily_ai_calls} onChange={(event) => setNumber('anonymous_daily_ai_calls', event.target.value)} /></label>
      <label>正式账户每日 AI 调用<input type="number" min="0" value={policy.registered_daily_ai_calls} onChange={(event) => setNumber('registered_daily_ai_calls', event.target.value)} /></label>
      <label>访客存储额度（MiB）<input type="number" min="0" value={Math.floor(policy.anonymous_storage_bytes / 1048576)} onChange={(event) => setNumber('anonymous_storage_bytes', String(Number(event.target.value) * 1048576))} /></label>
      <label>正式账户存储额度（MiB）<input type="number" min="0" value={Math.floor(policy.registered_storage_bytes / 1048576)} onChange={(event) => setNumber('registered_storage_bytes', String(Number(event.target.value) * 1048576))} /></label>
      <label>全局 Worker 并发任务数<input type="number" min="1" max="1024" value={policy.global_worker_concurrency} onChange={(event) => setNumber('global_worker_concurrency', event.target.value)} /></label>
      <label>每主体 Worker 并发任务数<input type="number" min="1" max="128" value={policy.per_principal_worker_concurrency} onChange={(event) => setNumber('per_principal_worker_concurrency', event.target.value)} /></label>
      <button className="auth-primary" disabled={busy}>保存策略</button>
    </form></section>
    <section className="auth-card"><h2>账户主体与角色</h2><div className="user-system-table-wrap"><table className="user-system-table"><thead><tr><th>主体</th><th>类型 / 状态</th><th>版本</th><th>最近访问</th><th>角色</th></tr></thead><tbody>
      {principals.map((principal) => <tr key={principal.id}><td><strong>{principal.display_name || principal.id}</strong><small>{principal.id}</small></td><td>{principal.kind} / {principal.status}</td><td>{principal.status_version}</td><td>{new Date(principal.last_seen_at).toLocaleString()}</td><td><select aria-label={`${principal.id} 的角色`} disabled={busy || principal.status !== 'active' || principal.kind !== 'user'} value={principal.role} onChange={(event) => void changeRole(principal, event.target.value as 'user' | 'admin')}><option value="user">普通用户</option><option value="admin">管理员</option></select></td></tr>)}
    </tbody></table>{principals.length === 0 && !error && <p>暂无账户主体。</p>}</div></section>
    <section className="auth-card"><h2>账户认领队列</h2><p className="auth-subtitle">重新处理前，请先确认冲突原因已解决。重试会重新核对资源归属和主体状态。</p><div className="user-system-table-wrap"><table className="user-system-table"><thead><tr><th>源主体</th><th>目标主体</th><th>状态</th><th>错误码</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
      {claims.map((row) => <tr key={row.id}><td><small>{row.source_owner_id}</small><small>认领 {row.id}</small></td><td><small>{row.target_owner_id}</small></td><td>{row.status}</td><td>{row.error_code || '—'}</td><td>{new Date(row.updated_at).toLocaleString()}</td><td>{row.status === 'blocked' && <button className="auth-secondary" disabled={busy} onClick={() => void retryClaim(row)}>重新核对</button>}</td></tr>)}
    </tbody></table>{claims.length === 0 && !error && <p>暂无认领记录。</p>}</div></section>
    <section className="auth-card"><h2>账户注销队列</h2><div className="user-system-table-wrap"><table className="user-system-table"><thead><tr><th>主体 ID</th><th>状态</th><th>错误码</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
      {deletions.map((row) => <tr key={row.id}><td><small>{row.principal_id}</small><small>请求 {row.id}</small></td><td>{row.status}</td><td>{row.error_code || '—'}</td><td>{new Date(row.updated_at).toLocaleString()}</td><td>{['blocked', 'retryable'].includes(row.status) && <button className="auth-secondary" disabled={busy} onClick={() => void deletionAction(row, 'retry')}>重新处理</button>}{['pending', 'retryable', 'blocked'].includes(row.status) && <button className="auth-secondary" disabled={busy} onClick={() => void deletionAction(row, 'restore')}>恢复账户</button>}</td></tr>)}
    </tbody></table>{deletions.length === 0 && !error && <p>暂无注销请求。</p>}</div></section>
  </main>
}
