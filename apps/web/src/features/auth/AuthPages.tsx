import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'

import { ApiError, setExpectedUserId } from '../../api/http'
import { authApi, type AuthSession, type PrincipalIdentity } from './authApi'

function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.status === 403 && error.message.includes('account is frozen')) {
    return '账户已冻结，认领或注销可能仍在处理；如果处理停止，数据会保留。'
  }
  if (error instanceof ApiError) return error.message
  return error instanceof Error ? error.message : '操作失败，请稍后重试'
}

const CLAIM_PENDING_STORAGE_KEY = 'notebuddy:claim-pending'
const CLAIM_IN_PROGRESS_STATUSES = ['pending', 'frozen', 'transferring', 'reconciled', 'failed_retryable']
const CLAIM_TERMINAL_STATUSES = ['completed', 'blocked']
const CLAIM_POLL_INTERVAL_MS = 2500
const CLAIM_POLL_TIMEOUT_MS = 15 * 60 * 1000

interface PendingClaim {
  eventId: string
  userId: string
  startedAt: number
}

/**
 * The Gateway accepts a claim before the Backend inbox creates the business
 * claim row, so `/identity` can report no claim for a while. Remember the
 * accepted outbox event locally, scoped to the target account, so the status
 * poll survives a refresh without letting another account inherit it.
 */
function readPendingClaim(userId: string | undefined): PendingClaim | null {
  if (!userId) return null
  try {
    const raw = window.sessionStorage.getItem(CLAIM_PENDING_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingClaim>
    if (
      typeof parsed.eventId !== 'string'
      || typeof parsed.userId !== 'string'
      || typeof parsed.startedAt !== 'number'
    ) {
      window.sessionStorage.removeItem(CLAIM_PENDING_STORAGE_KEY)
      return null
    }
    // Never let a different account resume another account's migration.
    if (parsed.userId !== userId) return null
    return { eventId: parsed.eventId, userId: parsed.userId, startedAt: parsed.startedAt }
  } catch {
    return null
  }
}

function writePendingClaim(claim: PendingClaim): void {
  try {
    window.sessionStorage.setItem(CLAIM_PENDING_STORAGE_KEY, JSON.stringify(claim))
  } catch {
    // Restricted contexts may deny session storage; the in-memory state still
    // keeps polling alive for the current page.
  }
}

function clearPendingClaim(): void {
  try {
    window.sessionStorage.removeItem(CLAIM_PENDING_STORAGE_KEY)
  } catch {
    // Nothing to clean up when storage is unavailable.
  }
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
  const [signInMethod, setSignInMethod] = useState<'password' | 'code'>('password')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [otp, setOtp] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [signupCodePending, setSignupCodePending] = useState(false)
  const [signinCodePending, setSigninCodePending] = useState(false)
  const [resetCodePending, setResetCodePending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const from = (location.state as { from?: string } | null)?.from ?? '/'
  const sessionExpired = Boolean((location.state as { expired?: boolean } | null)?.expired)

  function changeMode(next: AuthMode) {
    setMode(next); setSignupCodePending(false); setSigninCodePending(false); setResetCodePending(false)
    setSignInMethod('password'); setOtp(''); setPassword(''); setNewPassword(''); setError(''); setNotice('')
  }

  async function establishSession(session: AuthSession) {
    setExpectedUserId(session.user.id)
    const identity = await authApi.identity()
    if (identity.id !== session.user.id || identity.status !== 'active') throw new Error('账户当前不可用')
    navigate(from, { replace: true })
    window.location.reload()
  }

  async function sendCode() {
    if (mode === 'signup') await authApi.sendVerification(email.trim())
    else if (mode === 'forgot') await authApi.requestPasswordReset(email.trim())
    else await authApi.requestSignInCode(email.trim())
    if (mode === 'signup') setSignupCodePending(true)
    else if (mode === 'forgot') setResetCodePending(true)
    else setSigninCodePending(true)
    setOtp('')
    setNotice(mode === 'forgot' || mode === 'signin'
      ? '如果该邮箱已注册，验证码将发送到邮箱。'
      : '验证码已发送，请查收邮箱。')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(''); setNotice('')
    try {
      if (mode === 'signup') {
        if (signupCodePending) {
          await authApi.verifyEmailCode(email.trim(), otp.trim())
          changeMode('signin')
          setNotice('邮箱验证成功，现在可以登录。')
        } else {
          await authApi.signUp(name.trim(), email.trim(), password)
          setSignupCodePending(true)
          setNotice('验证码已发送，请查收邮箱并输入 6 位验证码。')
        }
      } else if (mode === 'forgot') {
        if (resetCodePending) {
          await authApi.resetPasswordWithCode(email.trim(), otp.trim(), newPassword)
          changeMode('signin')
          setNotice('密码已重置，请使用新密码登录。')
        } else {
          await sendCode()
        }
      } else if (signInMethod === 'code') {
        if (signinCodePending) {
          await authApi.clearDesktopSession()
          await establishSession(await authApi.signInWithCode(email.trim(), otp.trim()))
        } else {
          await sendCode()
        }
      } else {
        await authApi.clearDesktopSession()
        await establishSession(await authApi.signIn(email.trim(), password))
      }
    } catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }

  async function resendCode() {
    setBusy(true); setError(''); setNotice('')
    try { await sendCode() }
    catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }

  async function continueAnonymously() {
    setBusy(true); setError('')
    try { await authApi.clearDesktopSession(); await establishSession(await authApi.anonymous()) }
    catch (reason) { setError(messageOf(reason)) }
    finally { setBusy(false) }
  }

  const codePending = mode === 'signup' ? signupCodePending : mode === 'forgot' ? resetCodePending : signinCodePending
  return <main className="auth-screen"><section className="auth-card" aria-labelledby="auth-title">
    <Link className="auth-brand" to="/">NoteBuddy</Link>
    <h1 id="auth-title">{mode === 'signin' ? '欢迎回来' : mode === 'signup' ? '创建账户' : '重置密码'}</h1>
    <p className="auth-subtitle">{mode === 'forgot'
      ? resetCodePending ? '输入邮件中的验证码并设置新密码。' : '输入注册邮箱，我们会发送密码重置验证码。'
      : mode === 'signup' ? signupCodePending ? `验证码已发送至 ${email}。` : '注册后使用邮箱验证码完成验证。'
      : signInMethod === 'code' ? '使用邮箱验证码快速登录。' : '登录后，你的课程和学习资料会安全地保存在个人账户中。'}</p>
    {sessionExpired && <p className="auth-notice" role="status">登录状态已过期，请重新登录。</p>}
    <form className="auth-form" onSubmit={(event) => void submit(event)}>
      {mode === 'signup' && !signupCodePending && <label>昵称<input autoComplete="name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></label>}
      <label>邮箱<input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} readOnly={mode === 'signup' && signupCodePending} /></label>
      {mode === 'signup' && !signupCodePending && <label>密码<input type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>}
      {mode === 'signin' && signInMethod === 'password' && <label>密码<input type="password" autoComplete="current-password" required minLength={8} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} /></label>}
      {codePending && <label>6 位邮箱验证码<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))} /></label>}
      {mode === 'forgot' && resetCodePending && <label>新密码<input type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label>}
      {error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="auth-notice" role="status">{notice}</p>}
      <button className="auth-primary" type="submit" disabled={busy}>{busy ? '处理中…' : mode === 'signup'
        ? signupCodePending ? '验证邮箱' : '注册并发送验证码'
        : mode === 'forgot' ? resetCodePending ? '重置密码' : '发送重置验证码'
        : signInMethod === 'code' ? signinCodePending ? '验证码登录' : '发送登录验证码' : '登录'}</button>
    </form>
    {codePending && <button className="auth-secondary" onClick={() => void resendCode()} disabled={busy}>重新发送验证码</button>}
    {mode === 'signin' && <div className="auth-links"><button onClick={() => changeMode('forgot')}>忘记密码</button><button onClick={() => changeMode('signup')}>创建账户</button></div>}
    {mode !== 'signin' && <div className="auth-links"><button onClick={() => changeMode('signin')}>返回登录</button></div>}
    {mode === 'signin' && <>
      <button className="auth-secondary" onClick={() => { setSignInMethod(signInMethod === 'password' ? 'code' : 'password'); setSigninCodePending(false); setOtp(''); setError(''); setNotice('') }} disabled={busy}>
        {signInMethod === 'password' ? '改用邮箱验证码登录' : '改用密码登录'}
      </button>
      <button className="auth-secondary" onClick={() => void continueAnonymously()} disabled={busy}>先以访客身份使用</button>
    </>}
  </section></main>
}
export function VerifyEmailPage() {
  const location = useLocation()
  const error = new URLSearchParams(location.search).has('error')
  const message = error ? '邮箱验证未完成，请回到注册表单重新获取并输入验证码。' : '邮箱验证现已使用 6 位验证码，请返回注册表单继续。'
  return <main className="auth-screen"><section className="auth-card"><h1>邮箱验证</h1><p className={error ? 'auth-error' : 'auth-notice'} role={error ? 'alert' : 'status'}>{message}</p><Link className="auth-primary auth-link-button" to="/auth">前往登录</Link></section></main>
}

export function ResetPasswordPage() {
  return <main className="auth-screen"><section className="auth-card"><h1>重置密码</h1><p className="auth-subtitle">密码重置现使用邮箱验证码。请返回登录页，选择“忘记密码”继续。</p><Link className="auth-primary auth-link-button" to="/auth">前往登录</Link></section></main>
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
  const [claimAuthorizationActive, setClaimAuthorizationActive] = useState(false)
  const [claimPreview, setClaimPreview] = useState<Awaited<ReturnType<typeof authApi.previewAccountClaim>> | null>(null)
  const [claimBusy, setClaimBusy] = useState(false)
  const [pendingClaim, setPendingClaim] = useState<PendingClaim | null>(null)
  const [claimWaitExpired, setClaimWaitExpired] = useState(false)
  const [eventClaim, setEventClaim] = useState<{ status: string; errorCode: string | null } | null>(null)
  const [claimRejected, setClaimRejected] = useState(false)
  const claimStatusRequestInFlight = useRef(false)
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
      setPendingClaim(readPendingClaim(current?.user.id))
      if (current && !current.user.isAnonymous && current.user.emailVerified) {
        void authApi.previewAccountClaim().then((preview) => {
          if (!active) return
          setClaimAuthorizationActive(true)
          setClaimPreview(preview)
        }).catch((reason) => {
          if (active && reason?.status !== 404) setError(messageOf(reason))
        })
      }
    }).catch((reason) => { if (active) setError(messageOf(reason)) })
    return () => { active = false }
  }, [location.key])
  useEffect(() => {
    // While an accepted event id exists it is authoritative. The newest claim
    // recorded on the account may be an older, already completed migration, so
    // it must not terminate polling for the new one.
    const status = pendingClaim
      ? (eventClaim?.status ?? null)
      : identity?.account_claim_status
    if (status && CLAIM_TERMINAL_STATUSES.includes(status)) {
      setClaimWaitExpired(false)
      return
    }
    const inProgress = status ? CLAIM_IN_PROGRESS_STATUSES.includes(status) : false
    if (!pendingClaim && !inProgress) return
    if (pendingClaim && Date.now() - pendingClaim.startedAt > CLAIM_POLL_TIMEOUT_MS) {
      setClaimWaitExpired(true)
      return
    }
    let active = true
    const refresh = async () => {
      if (claimStatusRequestInFlight.current) return
      claimStatusRequestInFlight.current = true
      try {
        if (pendingClaim) {
          const result = await authApi.claimEventStatus(pendingClaim.eventId)
          if (!active) return
          if (result.outboxStatus === 'rejected') {
            clearPendingClaim()
            setPendingClaim(null)
            setEventClaim(null)
            setClaimRejected(true)
            setClaimWaitExpired(false)
            return
          }
          if (result.claim) {
            const nextClaim = { status: result.claim.claim_status, errorCode: result.claim.error_code }
            setEventClaim(nextClaim)
            if (CLAIM_TERMINAL_STATUSES.includes(nextClaim.status)) return
          }
        }
        const next = await authApi.identity()
        if (active) setIdentity(next)
      } catch {
        // Transient transport errors keep the last known state until timeout.
      } finally {
        claimStatusRequestInFlight.current = false
      }
    }
    const timer = window.setInterval(() => { void refresh() }, CLAIM_POLL_INTERVAL_MS)
    const timeoutTimer = pendingClaim
      ? window.setTimeout(() => {
          if (!active) return
          setClaimWaitExpired(true)
        }, Math.max(0, pendingClaim.startedAt + CLAIM_POLL_TIMEOUT_MS - Date.now()))
      : undefined
    return () => {
      active = false
      window.clearInterval(timer)
      if (timeoutTimer !== undefined) window.clearTimeout(timeoutTimer)
    }
  }, [identity?.account_claim_status, pendingClaim, eventClaim?.status])
  async function refreshClaimStatus() {
    if (!pendingClaim || claimStatusRequestInFlight.current) return
    claimStatusRequestInFlight.current = true
    setClaimBusy(true)
    setError('')
    try {
      const result = await authApi.claimEventStatus(pendingClaim.eventId)
      if (result.outboxStatus === 'rejected') {
        clearPendingClaim()
        setPendingClaim(null)
        setEventClaim(null)
        setClaimRejected(true)
        setClaimWaitExpired(false)
        return
      }
      if (result.claim) setEventClaim({ status: result.claim.claim_status, errorCode: result.claim.error_code })
      setIdentity(await authApi.identity())
      setClaimWaitExpired(false)
    } catch (reason) { setError(messageOf(reason)) }
    finally {
      claimStatusRequestInFlight.current = false
      setClaimBusy(false)
    }
  }
  async function revoke(sessionId: string) {
    try {
      setError(''); await authApi.revokeSession(sessionId)
      if (sessionId === session?.session.id) { clearPendingClaim(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload(); return }
      const remaining = await authApi.sessions(); setSessions(remaining)
    } catch (reason) { setError(messageOf(reason)) }
  }
  async function revokeOtherSessions() { try { await authApi.revokeOtherSessions(); setSessions(await authApi.sessions()); setNotice('其他设备的会话已退出。') } catch (reason) { setError(messageOf(reason)) } }
  async function revokeAllSessions() { try { clearPendingClaim(); await authApi.revokeSessions(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() } catch (reason) { setError(messageOf(reason)) } }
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
      setNotice('邮箱验证码已发送，请检查收件箱和垃圾邮件文件夹。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setVerificationBusy(false) }
  }
  async function signOut() { clearPendingClaim(); await authApi.signOut(); await authApi.clearDesktopSession(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() }
  async function beginClaim() {
    setError(''); setNotice(''); setClaimBusy(true); setClaimWaitExpired(false); setClaimRejected(false)
    try {
      const authorization = await authApi.startAccountClaim()
      setClaimAuthorizationActive(true)
      setNotice('升级授权已创建。保持当前账户有效，完成邮箱注册与验证后登录正式账户，再回到账户页面确认迁移。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  async function confirmClaim() {
    if (!claimAuthorizationActive) return
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      const result = await authApi.confirmAccountClaim()
      setIdentity(await authApi.identity())
      setNotice(result.status === 'delivered' ? '迁移已提交，正在安全转移资源。' : '迁移确认已排队，正在安全转移资源。')
      setClaimPreview(null)
      setClaimAuthorizationActive(false)
      // The Gateway has accepted the claim and returned the outbox event id.
      // The Backend may not have created the claim row yet, so remember the
      // event against this account and keep the status poll running.
      if (session?.user.id) {
        const claim = { eventId: result.eventId, userId: session.user.id, startedAt: Date.now() }
        writePendingClaim(claim)
        setPendingClaim(claim)
      }
      setClaimWaitExpired(false)
      setClaimRejected(false)
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  async function deleteAccount() {
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      await authApi.requestAccountDeletion()
      setExpectedUserId(undefined)
      setNotice('账户已冻结，正在撤销会话并清理关联数据。此操作不能撤销。')
      navigate('/auth', { replace: true })
      window.location.reload()
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  // Surface a Gateway-confirmed migration as pending even before the Backend
  // inbox creates the claim row, so the screen never silently stalls.
  const claimStatus = pendingClaim
    ? (eventClaim?.status ?? 'pending')
    : (identity?.account_claim_status ?? null)
  const claimErrorCode = eventClaim?.errorCode ?? identity?.account_claim_error_code ?? null
  return <section className="account-page"><header><p className="auth-brand">NoteBuddy / 账户</p><h1>账户与会话</h1></header>
    {error && <p className="auth-error" role="alert">{error}</p>}{notice && <p className="auth-notice" role="status">{notice}</p>}
    {identity?.role === 'admin' && identity.user_admin_enabled === true && <Link className="user-system-admin-link" to="/admin/user-system">打开用户系统管理</Link>}
    <section className="auth-card"><h2>个人资料</h2><p>{session?.user.name || '访客'}{session?.user.isAnonymous ? ' · 访客账户' : ''}</p>{identity && <p className="auth-subtitle">{identity.daily_ai_limit_enabled === true ? `今日 AI 使用 ${identity.daily_ai_calls_used} / ${identity.daily_ai_calls_limit} 次 · ` : ""}文件占用 {(identity.storage_bytes_used / 1048576).toFixed(1)} / {(identity.storage_bytes_limit / 1048576).toFixed(1)} MB{identity.anonymous_retention_days ? ` · 访客数据保留 ${identity.anonymous_retention_days} 天` : ''}</p>}<form className="auth-form" onSubmit={(event) => void updateName(event)}><label>昵称<input autoComplete="name" required maxLength={100} value={displayName} onChange={(event) => setDisplayName(event.target.value)} /></label><button className="auth-primary" disabled={nameBusy || !displayName.trim()}>{nameBusy ? '正在保存…' : '保存昵称'}</button></form>{session?.user.email && !session.user.isAnonymous && <p>{session.user.email} · {session.user.emailVerified ? '已验证' : '未验证'}</p>}{session?.user.email && !session.user.isAnonymous && !session.user.emailVerified && <button className="auth-secondary" disabled={verificationBusy} onClick={() => void resendVerification()}>{verificationBusy ? '正在发送…' : '重新发送验证验证码'}</button>}{session?.user.isAnonymous ? <p className="auth-subtitle">完成账户认领后可绑定邮箱。</p> : <form className="auth-form" onSubmit={(event) => void changeEmail(event)}><label>新邮箱<input type="email" autoComplete="email" required maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} /></label><button className="auth-primary" disabled={emailBusy}>{emailBusy ? '正在发送…' : '验证并更改邮箱'}</button><p className="auth-subtitle">先确认当前邮箱，再验证新邮箱；验证完成前当前邮箱不会改变。</p></form>}<button className="auth-danger" onClick={() => void signOut()}>退出登录</button></section>
    <section className="auth-card"><h2>登录会话</h2><ul className="auth-session-list">{sessions.map((item) => <li key={item.id}><span>{item.id === session?.session.id ? '当前设备 · ' : ''}创建于 {new Date(item.createdAt).toLocaleString()}<br />到期于 {new Date(item.expiresAt).toLocaleString()}</span><button onClick={() => void revoke(item.id)}>撤销</button></li>)}</ul>{sessions.length === 0 && <p>暂无会话信息</p>}<button className="auth-secondary" onClick={() => void revokeOtherSessions()}>退出其他设备</button><button className="auth-danger" onClick={() => void revokeAllSessions()}>退出所有设备</button></section>
    <section className="auth-card"><h2>修改密码</h2>{session?.user.isAnonymous ? <p className="auth-subtitle">访客账户尚未设置密码。完成安全的账户认领后可设置密码。</p> : <form className="auth-form" onSubmit={(event) => void changePassword(event)}><label>当前密码<input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} /></label><label>新密码<input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} /></label><button className="auth-primary">更新密码并退出其他设备</button></form>}</section>
    <section className="auth-card"><h2>账户安全</h2>{claimStatus && <p className={claimStatus === 'completed' ? 'auth-notice' : claimStatus === 'blocked' ? 'auth-error' : 'auth-subtitle'} role="status">账户迁移状态：{({ pending: '已提交，等待处理', frozen: '访客账户已冻结', transferring: '正在转移资源', reconciled: '正在核对迁移结果', completed: '迁移完成', failed_retryable: '迁移遇到暂时问题，系统将自动重试', blocked: '迁移失败，账户已冻结，数据仍保留' } as Record<string, string>)[claimStatus] ?? claimStatus}{claimErrorCode ? `（${claimErrorCode}）` : ''}</p>}{claimRejected && <p className="auth-error" role="status">迁移事件已被网关拒绝，未产生任何迁移。本次迁移未开始，请返回访客账户重新发起。</p>}{claimWaitExpired && pendingClaim && <><p className="auth-error" role="status">迁移仍在处理中，自动查询已暂停。你可以手动重新查询服务器状态。</p><button className="auth-secondary" disabled={claimBusy} onClick={() => void refreshClaimStatus()}>重新查询迁移状态</button></>}{session?.user.isAnonymous ? <><p className="auth-subtitle">这是一个独立的访客账户。课程、笔记和文件保存在此账户下；会话过期不会立即清除账户数据。</p><button className="auth-primary" disabled={claimBusy} onClick={() => void beginClaim()}>{claimBusy ? '正在创建授权…' : '升级并保留学习数据'}</button></> : claimAuthorizationActive ? <><p className="auth-subtitle">确认后，系统会冻结访客账户并将预览中的资源转移到当前已验证账户。</p>{claimPreview && <><p>{claimPreview.ready ? '资源已核对，可以迁移。' : '当前资源需要处理后才能迁移。'} · 共 {claimPreview.total_bytes.toLocaleString()} 字节</p><ul>{Object.entries(claimPreview.resource_counts).map(([name, count]) => <li key={name}>{name}：{count}</li>)}</ul>{claimPreview.conflict_codes.length > 0 && <p className="auth-error">待处理事项：{claimPreview.conflict_codes.join('、')}</p>}<button className="auth-primary" disabled={claimBusy || !claimPreview.ready} onClick={() => void confirmClaim()}>{claimBusy ? '正在确认…' : '确认迁移资源'}</button></>}</> : <p className="auth-subtitle">账户注销将冻结当前身份、撤销登录会话并清理归属资源。如遇无法安全清理的数据，账户将保持冻结且数据保留。</p>}{session && <><label className="auth-delete-confirm"><input type="checkbox" checked={deletionConfirmed} onChange={(event) => setDeletionConfirmed(event.target.checked)} />我已了解账户数据将被清理，且无法撤销。</label><button className="auth-danger" disabled={claimBusy || !deletionConfirmed} onClick={() => void deleteAccount()}>{claimBusy ? '正在提交注销…' : '注销并删除账户数据'}</button></>}</section>
  </section>
}
