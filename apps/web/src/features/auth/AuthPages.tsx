import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'

import { ApiError, setExpectedUserId } from '../../api/http'
import { authApi, type AuthSession, type PrincipalIdentity } from './authApi'

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : '操作失败，请稍后重试'
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<'loading' | 'ready' | 'signed-out' | 'error'>('loading')
  const [error, setError] = useState('')
  const [bootstrapEpoch, setBootstrapEpoch] = useState(0)
  const location = useLocation()
  const navigate = useNavigate()

  useEffect(() => {
    let active = true
    setState('loading')
    setError('')
    void authApi.session().then(async (session) => {
      if (!active) return
      if (!session?.user?.id) {
        setExpectedUserId(undefined)
        setState('signed-out')
        return
      }
      setExpectedUserId(session.user.id)
      const identity = await authApi.identity()
      if (!active) return
      if (identity.id !== session.user.id || identity.status !== 'active') {
        throw new Error(identity.status === 'frozen' ? '账户正在处理中，暂时无法访问' : '账户状态不可用')
      }
      setState('ready')
    }).catch((reason: unknown) => {
      if (!active) return
      setError(messageOf(reason))
      setState('error')
    })
    return () => { active = false }
  }, [bootstrapEpoch])

  useEffect(() => {
    const accountChanged = () => {
      // Remove the previous identity before bootstrapping the session now held
      // by the browser cookie jar. This unmounts WorkspaceProvider in between.
      setExpectedUserId(undefined)
      setState('loading')
      setBootstrapEpoch((epoch) => epoch + 1)
    }
    window.addEventListener('notebuddy:account-changed', accountChanged)
    return () => window.removeEventListener('notebuddy:account-changed', accountChanged)
  }, [])

  useEffect(() => {
    const expire = () => {
      void authApi.clearDesktopSession().catch(() => undefined)
      setExpectedUserId(undefined)
      setState('signed-out')
      navigate('/auth', { replace: true, state: { from: location.pathname, expired: true } })
    }
    window.addEventListener('notebuddy:auth-required', expire)
    return () => window.removeEventListener('notebuddy:auth-required', expire)
  }, [location.pathname, navigate])

  if (state === 'loading') return <main className="auth-screen"><p role="status">正在检查登录状态…</p></main>
  if (state === 'signed-out') return <Navigate to="/auth" replace state={{ from: location.pathname }} />
  if (state === 'error') return <main className="auth-screen"><section className="auth-card"><h1>暂时无法验证账户</h1><p className="auth-error" role="alert">{error}</p><button className="auth-primary" onClick={() => window.location.reload()}>重试</button><button className="auth-secondary" onClick={() => { setExpectedUserId(undefined); window.location.assign('/auth') }}>退出并重新登录</button></section></main>
  return <>{children}</>
}

type AuthMode = 'signin' | 'signup' | 'forgot'

export function AuthPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [mode, setMode] = useState<AuthMode>('signin')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const from = (location.state as { from?: string } | null)?.from ?? '/'
  const sessionExpired = Boolean((location.state as { expired?: boolean } | null)?.expired)

  async function establishSession(session: AuthSession) {
    setExpectedUserId(session.user.id)
    const identity = await authApi.identity()
    if (identity.id !== session.user.id || identity.status !== 'active') throw new Error('账户当前不可用')
    navigate(from, { replace: true })
    window.location.reload()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      if (mode === 'forgot') {
        await authApi.requestPasswordReset(email)
        setNotice('如果该邮箱已注册，重置说明将发送到邮箱。')
      } else if (mode === 'signup') {
        await authApi.signUp(name.trim(), email.trim(), password)
        setNotice('注册已提交。请查收验证邮件，验证后再登录。')
        setMode('signin')
      } else {
        await authApi.clearDesktopSession()
        const session = await authApi.signIn(email.trim(), password)
        await establishSession(session)
      }
    } catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }

  async function continueAnonymously() {
    setBusy(true); setError('')
    try { await authApi.clearDesktopSession(); await establishSession(await authApi.anonymous()) }
    catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }

  return <main className="auth-screen"><section className="auth-card" aria-labelledby="auth-title">
    <Link className="auth-brand" to="/">NoteBuddy</Link>
    <h1 id="auth-title">{mode === 'signin' ? '欢迎回来' : mode === 'signup' ? '创建账户' : '重置密码'}</h1>
    <p className="auth-subtitle">{mode === 'forgot' ? '输入注册邮箱，我们会发送重置说明。' : '登录后，你的课程和学习资料会安全地保存在个人账户中。'}</p>
    {sessionExpired && <p className="auth-notice" role="status">登录状态已过期，请重新登录。</p>}
    <form className="auth-form" onSubmit={(event) => void submit(event)}>
      {mode === 'signup' && <label>昵称<input autoComplete="name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></label>}
      <label>邮箱<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      {mode !== 'forgot' && <label>密码<input type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} required minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>}
      {error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="auth-notice" role="status">{notice}</p>}
      <button className="auth-primary" type="submit" disabled={busy}>{busy ? '处理中…' : mode === 'signin' ? '登录' : mode === 'signup' ? '注册并验证邮箱' : '发送重置说明'}</button>
    </form>
    <div className="auth-links">
      {mode === 'signin' ? <><button onClick={() => setMode('forgot')}>忘记密码</button><button onClick={() => setMode('signup')}>创建账户</button></> : <button onClick={() => setMode('signin')}>返回登录</button>}
    </div>
    {mode === 'signin' && <><button className="auth-secondary" onClick={() => void continueAnonymously()} disabled={busy}>先以访客身份使用</button>{error && email && <button className="auth-secondary" onClick={() => { setBusy(true); void authApi.sendVerification(email.trim()).then(() => setNotice('如果邮箱尚未验证，验证链接已发送。')).catch((reason) => setError(messageOf(reason))).finally(() => setBusy(false)) }}>重新发送验证邮件</button>}</>}
  </section></main>
}

export function VerifyEmailPage() {
  const location = useLocation()
  const error = new URLSearchParams(location.search).has('error')
  const message = error ? '验证链接无效或已过期，请重新发送验证邮件。' : '邮箱验证完成，请返回登录。'
  return <main className="auth-screen"><section className="auth-card"><h1>邮箱验证</h1><p className={error ? 'auth-error' : 'auth-notice'} role={error ? 'alert' : 'status'}>{message}</p><Link className="auth-primary auth-link-button" to="/auth">前往登录</Link></section></main>
}

export function ResetPasswordPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const token = new URLSearchParams(location.search).get('token') ?? ''
  const [password, setPassword] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('')
    try { await authApi.resetPassword(token, password); setMessage('密码已更新，请使用新密码登录。'); setTimeout(() => navigate('/auth'), 1200) }
    catch (error) { setMessage(messageOf(error)) }
    finally { setBusy(false) }
  }
  return <main className="auth-screen"><section className="auth-card"><h1>设置新密码</h1>{!token ? <p className="auth-error" role="alert">重置链接缺少有效凭据。</p> : <form className="auth-form" onSubmit={(event) => void submit(event)}><label>新密码<input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={password} onChange={(event) => setPassword(event.target.value)} /></label><button className="auth-primary" disabled={busy}>更新密码</button></form>}{message && <p role="status">{message}</p>}</section></main>
}

export function AccountPage() {
  const location = useLocation()
  const [session, setSession] = useState<AuthSession | null>(null)
  const [identity, setIdentity] = useState<PrincipalIdentity | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [sessions, setSessions] = useState<Array<{ id: string; createdAt: string; expiresAt: string }>>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [nameBusy, setNameBusy] = useState(false)
  const [verificationBusy, setVerificationBusy] = useState(false)
  const [claimAuthorizationId, setClaimAuthorizationId] = useState(() => {
    try { return localStorage.getItem('notebuddy.account-claim-authorization') ?? '' } catch { return '' }
  })
  const [claimPreview, setClaimPreview] = useState<Awaited<ReturnType<typeof authApi.previewAccountClaim>> | null>(null)
  const [claimBusy, setClaimBusy] = useState(false)
  const [deletionConfirmed, setDeletionConfirmed] = useState(false)
  const navigate = useNavigate()
  useEffect(() => {
    let active = true
    void Promise.all([authApi.session(), authApi.sessions(), authApi.identity()]).then(([current, list, principal]) => {
      if (!active) return
      setSession(current)
      setDisplayName(current?.user.name ?? '')
      setSessions(list)
      setIdentity(principal)
      if (current && !current.user.isAnonymous && claimAuthorizationId) {
        void authApi.previewAccountClaim(claimAuthorizationId).then(setClaimPreview).catch((reason) => setError(messageOf(reason)))
      }
    }).catch((reason) => { if (active) setError(messageOf(reason)) })
    return () => { active = false }
  }, [location.key, claimAuthorizationId])
  useEffect(() => {
    const status = identity?.account_claim_status
    if (!status || !['pending', 'frozen', 'transferring', 'reconciled', 'failed_retryable'].includes(status)) return
    let active = true
    const timer = window.setInterval(() => {
      void authApi.identity().then((next) => { if (active) setIdentity(next) }).catch(() => undefined)
    }, 2500)
    return () => { active = false; window.clearInterval(timer) }
  }, [identity?.account_claim_status])
  async function revoke(sessionId: string) {
    try {
      setError(''); await authApi.revokeSession(sessionId)
      if (sessionId === session?.session.id) { setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload(); return }
      const remaining = await authApi.sessions(); setSessions(remaining)
    } catch (reason) { setError(messageOf(reason)) }
  }
  async function revokeOtherSessions() { try { await authApi.revokeOtherSessions(); setSessions(await authApi.sessions()); setNotice('其他设备的会话已退出。') } catch (reason) { setError(messageOf(reason)) } }
  async function revokeAllSessions() { try { await authApi.revokeSessions(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() } catch (reason) { setError(messageOf(reason)) } }
  async function changePassword(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice('')
    try { await authApi.changePassword(currentPassword, newPassword); setCurrentPassword(''); setNewPassword(''); setSessions(await authApi.sessions()); setNotice('密码已更新，其他设备已退出。') }
    catch (reason) { setError(messageOf(reason)) }
  }
  async function changeEmail(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice(''); setEmailBusy(true)
    try {
      await authApi.changeEmail(newEmail.trim())
      setNewEmail('')
      setNotice('确认邮件已发送到当前邮箱。确认后还需验证新邮箱，完成前当前邮箱不会改变。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setEmailBusy(false) }
  }
  async function updateName(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice(''); setNameBusy(true)
    try {
      const result = await authApi.updateName(displayName.trim())
      setSession((current) => current ? { ...current, user: result.user } : current)
      setDisplayName(result.user.name)
      setNotice('资料已更新。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setNameBusy(false) }
  }
  async function resendVerification() {
    if (!session?.user.email) return
    setError(''); setNotice(''); setVerificationBusy(true)
    try {
      await authApi.sendVerification(session.user.email)
      setNotice('验证邮件已发送，请检查收件箱和垃圾邮件文件夹。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setVerificationBusy(false) }
  }
  async function signOut() { await authApi.signOut(); await authApi.clearDesktopSession(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() }
  async function beginClaim() {
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      const authorization = await authApi.startAccountClaim()
      try { localStorage.setItem('notebuddy.account-claim-authorization', authorization.authorizationId) } catch { /* The authorization remains recoverable from the current session. */ }
      setClaimAuthorizationId(authorization.authorizationId)
      setNotice('升级授权已创建。保持当前账户有效，完成邮箱注册与验证后登录正式账户，再回到账户页面确认迁移。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  async function confirmClaim() {
    if (!claimAuthorizationId) return
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      const result = await authApi.confirmAccountClaim(claimAuthorizationId)
      setIdentity(await authApi.identity())
      setNotice(result.status === 'delivered' ? '迁移已提交，正在安全转移资源。' : '迁移确认已排队，正在安全转移资源。')
      setClaimPreview(null)
      try { localStorage.removeItem('notebuddy.account-claim-authorization') } catch { /* No local authorization cache. */ }
      setClaimAuthorizationId('')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  async function deleteAccount() {
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      await authApi.requestAccountDeletion()
      try { localStorage.removeItem('notebuddy.account-claim-authorization') } catch { /* No local authorization cache. */ }
      setExpectedUserId(undefined)
      setNotice('账户已冻结，正在撤销会话并清理关联数据。此操作不能撤销。')
      navigate('/auth', { replace: true })
      window.location.reload()
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  return <section className="account-page"><header><p className="auth-brand">NoteBuddy / 账户</p><h1>账户与会话</h1></header>
    {error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="auth-notice" role="status">{notice}</p>}
    {identity?.role === 'admin' && <Link className="user-system-admin-link" to="/admin/user-system">打开用户系统管理</Link>}
    <section className="auth-card"><h2>个人资料</h2><p>{session?.user.name || '访客'}{session?.user.isAnonymous ? ' · 访客账户' : ''}</p>{identity && <p className="auth-subtitle">今日 AI 使用 {identity.daily_ai_calls_used} / {identity.daily_ai_calls_limit} 次 · 文件占用 {(identity.storage_bytes_used / 1048576).toFixed(1)} / {(identity.storage_bytes_limit / 1048576).toFixed(1)} MB{identity.anonymous_retention_days ? ` · 访客数据保留 ${identity.anonymous_retention_days} 天` : ''}</p>}<form className="auth-form" onSubmit={(event) => void updateName(event)}><label>昵称<input autoComplete="name" required maxLength={100} value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label><button className="auth-primary" disabled={nameBusy || !displayName.trim()}>{nameBusy ? '正在保存…' : '保存昵称'}</button></form>{session?.user.email && !session.user.isAnonymous && <p>{session.user.email} · {session.user.emailVerified ? '已验证' : '未验证'}</p>}{session?.user.email && !session.user.isAnonymous && !session.user.emailVerified && <button className="auth-secondary" disabled={verificationBusy} onClick={() => void resendVerification()}>{verificationBusy ? '正在发送…' : '重新发送验证邮件'}</button>}{session?.user.isAnonymous ? <p className="auth-subtitle">完成账户认领后可绑定邮箱。</p> : <form className="auth-form" onSubmit={(event) => void changeEmail(event)}><label>新邮箱<input type="email" autoComplete="email" required maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label><button className="auth-primary" disabled={emailBusy}>{emailBusy ? '正在发送…' : '验证并更改邮箱'}</button><p className="auth-subtitle">先确认当前邮箱，再验证新邮箱；验证完成前当前邮箱不会改变。</p></form>}<button className="auth-danger" onClick={() => void signOut()}>退出登录</button></section>
    <section className="auth-card"><h2>登录会话</h2><ul className="auth-session-list">{sessions.map((item) => <li key={item.id}><span>{item.id === session?.session.id ? '当前设备 · ' : ''}创建于 {new Date(item.createdAt).toLocaleString()}<br />到期于 {new Date(item.expiresAt).toLocaleString()}</span><button onClick={() => void revoke(item.id)}>撤销</button></li>)}</ul>{sessions.length === 0 && <p>暂无会话信息</p>}<button className="auth-secondary" onClick={() => void revokeOtherSessions()}>退出其他设备</button><button className="auth-danger" onClick={() => void revokeAllSessions()}>退出所有设备</button></section>
    <section className="auth-card"><h2>修改密码</h2>{session?.user.isAnonymous ? <p className="auth-subtitle">访客账户尚未设置密码。完成安全的账户认领后可设置密码。</p> : <form className="auth-form" onSubmit={(event) => void changePassword(event)}><label>当前密码<input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label><label>新密码<input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label><button className="auth-primary">更新密码并退出其他设备</button></form>}</section>
    <section className="auth-card"><h2>账户安全</h2>{identity?.account_claim_status && <p className={identity.account_claim_status === 'completed' ? 'auth-notice' : identity.account_claim_status === 'manual_review' ? 'auth-error' : 'auth-subtitle'} role="status">账户迁移状态：{({ pending: '已提交，等待处理', frozen: '访客账户已冻结', transferring: '正在转移资源', reconciled: '正在核对迁移结果', completed: '迁移完成', failed_retryable: '迁移遇到暂时问题，系统将自动重试', manual_review: '需要管理员处理' } as Record<string, string>)[identity.account_claim_status] ?? identity.account_claim_status}{identity.account_claim_error_code ? `（${identity.account_claim_error_code}）` : ''}</p>}{session?.user.isAnonymous ? <><p className="auth-subtitle">这是一个独立的访客账户。课程、笔记和文件保存在此账户下；会话过期不会立即清除账户数据。</p><button className="auth-primary" disabled={claimBusy} onClick={() => void beginClaim()}>{claimBusy ? '正在创建授权…' : '升级并保留学习数据'}</button></> : claimAuthorizationId ? <><p className="auth-subtitle">确认后，系统会冻结访客账户并将预览中的资源转移到当前已验证账户。</p>{claimPreview && <><p>{claimPreview.ready ? '资源已核对，可以迁移。' : '当前资源需要处理后才能迁移。'} · 共 {claimPreview.total_bytes.toLocaleString()} 字节</p><ul>{Object.entries(claimPreview.resource_counts).map(([name, count]) => <li key={name}>{name}：{count}</li>)}</ul>{claimPreview.conflict_codes.length > 0 && <p className="auth-error">待处理事项：{claimPreview.conflict_codes.join('、')}</p>}<button className="auth-primary" disabled={claimBusy || !claimPreview.ready} onClick={() => void confirmClaim()}>{claimBusy ? '正在确认…' : '确认迁移资源'}</button></>}</> : <p className="auth-subtitle">账户注销将冻结当前身份、撤销登录会话并清理归属资源。无法安全归属的数据会进入管理员复核。</p>}{session && <><label className="auth-delete-confirm"><input type="checkbox" checked={deletionConfirmed} onChange={(event) => setDeletionConfirmed(event.target.checked)} />我已了解账户数据将被清理，且无法撤销。</label><button className="auth-danger" disabled={claimBusy || !deletionConfirmed} onClick={() => void deleteAccount()}>{claimBusy ? '正在提交注销…' : '注销并删除账户数据'}</button></>}</section>
  </section>
}
