import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'

import { ApiError, request } from '../../api/http'
import './admin.css'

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
const kindLabel = (kind: string) => ({ user: '正式账户', anonymous: '访客' } as Record<string, string>)[kind] ?? kind
const statusLabel = (status: string) => ({
  active: '正常', frozen: '已冻结', retired: '已停用',
  pending: '待处理', processing: '处理中', retryable: '可重试', blocked: '受阻', completed: '已完成', failed: '失败',
} as Record<string, string>)[status] ?? status
const dateTime = (value: string) => value ? new Date(value).toLocaleString('zh-CN') : '—'

export function UserSystemAdminPage() {
  const [policy, setPolicy] = useState<Policy>(defaultPolicy)
  const [principals, setPrincipals] = useState<Principal[]>([])
  const [deletions, setDeletions] = useState<Deletion[]>([])
  const [claims, setClaims] = useState<Claim[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [available, setAvailable] = useState(true)
  const [forbidden, setForbidden] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const refresh = useCallback(async () => {
    setError(''); setForbidden(false); setLoaded(false)
    try {
      const [nextPolicy, nextPrincipals, nextDeletions, nextClaims] = await Promise.all([
        request<Policy>(`${endpoint}/policy`),
        request<Principal[]>(`${endpoint}/principals?limit=500`),
        request<Deletion[]>(`${endpoint}/deletions`),
        request<Claim[]>(`${endpoint}/claims`),
      ])
      setLoaded(true)
      setPolicy(nextPolicy); setPrincipals(nextPrincipals); setDeletions(nextDeletions); setClaims(nextClaims)
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 404) setAvailable(false)
      else if (reason instanceof ApiError && reason.status === 403) setForbidden(true)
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

  if (!available) return <main className="account-page user-system-admin"><section className="admin-state" role="status">
    <h1>管理功能未启用</h1>
    <p>当前环境未开放用户系统管理页面。账户策略与队列不受影响。</p>
    <Link className="admin-state-link" to="/">返回首页</Link>
  </section></main>
  if (forbidden) return <main className="account-page user-system-admin"><section className="admin-state" role="alert">
    <h1>权限不足</h1>
    <p>当前账户没有管理员权限，无法查看或修改用户系统策略与队列。</p>
    <Link className="admin-state-link" to="/">返回首页</Link>
  </section></main>

  return <main className="account-page user-system-admin">
    <header className="admin-head">
      <div>
        <h1>用户系统管理</h1>
        <p>管理账户策略、主体角色和待处理生命周期请求。保存时，服务器会再次核对管理员权限。</p>
      </div>
      <button className="admin-refresh" type="button" onClick={() => void refresh()} disabled={busy || !loaded}>刷新</button>
    </header>
    {error && <div className="admin-notice is-error" role="alert"><span>{error}</span><button type="button" onClick={() => void refresh()}>重新读取</button></div>}
    {notice && <div className="admin-notice is-success" role="status">{notice}</div>}
    {!loaded && !error && <section className="admin-state" role="status"><h2>正在读取用户系统…</h2><p>策略、主体与队列读取完成后会显示在这里。</p></section>}
    {loaded && <>
      <section className="admin-section" aria-labelledby="admin-policy-title">
        <header className="admin-section-head"><h2 id="admin-policy-title">账户与 Worker 策略</h2><p>保存后立即生效，并会重新读取服务端返回值。</p></header>
        <form className="admin-policy" onSubmit={(event) => void savePolicy(event)}>
          <fieldset className="admin-fieldset">
            <legend>账户策略</legend>
            <label className="admin-toggle"><input type="checkbox" checked={policy.allow_anonymous} onChange={(event) => setPolicy((current) => ({ ...current, allow_anonymous: event.target.checked }))} />开放匿名账户创建</label>
            <label>访客账户保留天数<input type="number" min="1" max="3650" value={policy.anonymous_retention_days} onChange={(event) => setNumber('anonymous_retention_days', event.target.value)} /></label>
            <label>访客每日 AI 调用<input type="number" min="0" value={policy.anonymous_daily_ai_calls} onChange={(event) => setNumber('anonymous_daily_ai_calls', event.target.value)} /></label>
            <label>正式账户每日 AI 调用<input type="number" min="0" value={policy.registered_daily_ai_calls} onChange={(event) => setNumber('registered_daily_ai_calls', event.target.value)} /></label>
            <label>访客存储额度（MiB）<input type="number" min="0" value={Math.floor(policy.anonymous_storage_bytes / 1048576)} onChange={(event) => setNumber('anonymous_storage_bytes', String(Number(event.target.value) * 1048576))} /></label>
            <label>正式账户存储额度（MiB）<input type="number" min="0" value={Math.floor(policy.registered_storage_bytes / 1048576)} onChange={(event) => setNumber('registered_storage_bytes', String(Number(event.target.value) * 1048576))} /></label>
          </fieldset>
          <fieldset className="admin-fieldset">
            <legend>Worker 策略</legend>
            <label>全局 Worker 并发任务数<input type="number" min="1" max="1024" value={policy.global_worker_concurrency} onChange={(event) => setNumber('global_worker_concurrency', event.target.value)} /></label>
            <label>每主体 Worker 并发任务数<input type="number" min="1" max="128" value={policy.per_principal_worker_concurrency} onChange={(event) => setNumber('per_principal_worker_concurrency', event.target.value)} /></label>
          </fieldset>
          <div className="admin-policy-foot"><button className="admin-save" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存策略'}</button></div>
        </form>
      </section>
      <section className="admin-section" aria-labelledby="admin-principals-title">
        <header className="admin-section-head"><h2 id="admin-principals-title">账户主体与角色</h2><p>角色变更由服务端校验；访客与停用主体不能设为管理员。</p></header>
        <div className="user-system-table-wrap" role="region" aria-label="账户主体列表" tabIndex={0}><table className="user-system-table"><thead><tr><th>主体</th><th>类型 / 状态</th><th>版本</th><th>最近访问</th><th>角色</th></tr></thead><tbody>
          {principals.map((principal) => <tr key={principal.id}><td><strong>{principal.display_name || principal.id}</strong><small title={principal.id}>{principal.id}</small></td><td>{kindLabel(principal.kind)} / {statusLabel(principal.status)}</td><td>{principal.status_version}</td><td>{dateTime(principal.last_seen_at)}</td><td><select aria-label={`${principal.id} 的角色`} disabled={busy || principal.status !== 'active' || principal.kind !== 'user'} value={principal.role} onChange={(event) => void changeRole(principal, event.target.value as 'user' | 'admin')}><option value="user">普通用户</option><option value="admin">管理员</option></select></td></tr>)}
        </tbody></table>{principals.length === 0 && <p className="admin-empty">暂无账户主体。</p>}</div>
      </section>
      <section className="admin-section" aria-labelledby="admin-claims-title">
        <header className="admin-section-head"><h2 id="admin-claims-title">账户认领队列</h2><p>重新处理前，请先确认冲突原因已解决。重试会重新核对资源归属和主体状态。</p></header>
        <div className="user-system-table-wrap" role="region" aria-label="账户认领队列" tabIndex={0}><table className="user-system-table"><thead><tr><th>源主体</th><th>目标主体</th><th>状态</th><th>错误码</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
          {claims.map((row) => <tr key={row.id}><td><small title={row.source_owner_id}>{row.source_owner_id}</small><small>认领 {row.id}</small></td><td><small title={row.target_owner_id}>{row.target_owner_id}</small></td><td><span className={`admin-status is-${row.status}`}>{statusLabel(row.status)}</span></td><td>{row.error_code ? <code>{row.error_code}</code> : '—'}</td><td>{dateTime(row.updated_at)}</td><td>{row.status === 'blocked' && <button className="admin-action" disabled={busy} onClick={() => void retryClaim(row)}>重新核对</button>}</td></tr>)}
        </tbody></table>{claims.length === 0 && <p className="admin-empty">暂无认领记录。</p>}</div>
      </section>
      <section className="admin-section" aria-labelledby="admin-deletions-title">
        <header className="admin-section-head"><h2 id="admin-deletions-title">账户注销队列</h2><p>恢复账户与重置注销为服务端受理的队列动作，完成后以重新读取的状态为准。</p></header>
        <div className="user-system-table-wrap" role="region" aria-label="账户注销队列" tabIndex={0}><table className="user-system-table"><thead><tr><th>主体 ID</th><th>状态</th><th>错误码</th><th>更新时间</th><th>操作</th></tr></thead><tbody>
          {deletions.map((row) => <tr key={row.id}><td><small title={row.principal_id}>{row.principal_id}</small><small>请求 {row.id}</small></td><td><span className={`admin-status is-${row.status}`}>{statusLabel(row.status)}</span></td><td>{row.error_code ? <code>{row.error_code}</code> : '—'}</td><td>{dateTime(row.updated_at)}</td><td><div className="admin-row-actions">{['blocked', 'retryable'].includes(row.status) && <button className="admin-action" disabled={busy} onClick={() => void deletionAction(row, 'retry')}>重新处理</button>}{['pending', 'retryable', 'blocked'].includes(row.status) && <button className="admin-action" disabled={busy} onClick={() => void deletionAction(row, 'restore')}>恢复账户</button>}</div></td></tr>)}
        </tbody></table>{deletions.length === 0 && <p className="admin-empty">暂无注销请求。</p>}</div>
      </section>
    </>}
  </main>
}
