import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'

import { SettingsPanel } from '../../components/SettingsPanel'
import { ApiError, setExpectedUserId } from '../../api/http'
import { authApi, type AuthSession, type PrincipalIdentity } from './authApi'
import { invalidateAccountAvatar, useAccountAvatar } from './avatarStore'
import { UserAIProvidersPanel } from './UserAIProvidersPanel'

const AUTH_ERROR_CODE_MESSAGES: Record<string, string> = {
  INVALID_OTP: '验证码不正确，请核对邮件中的 6 位数字。',
  OTP_EXPIRED: '验证码已过期（有效期 5 分钟），请重新发送验证码。',
  TOO_MANY_ATTEMPTS: '验证码输错次数过多（最多 3 次），请重新获取验证码。',
  INVALID_EMAIL_OR_PASSWORD: '邮箱或密码错误，请检查后重试。',
  EMAIL_NOT_VERIFIED: '该邮箱尚未验证，请先完成邮箱验证码验证。',
  USER_ALREADY_EXISTS: '该邮箱已注册，请直接登录或使用找回密码。',
  SIGNUP_EXPIRED: '注册验证会话已变更，请重新填写注册信息并获取新验证码。',
  REAUTH_REQUIRED: '为了账户安全，请重新登录后再注销账户。',
  SESSION_NOT_FRESH: '为了保护账户安全，请重新登录后管理登录设备。',
}
function messageOf(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 && error.message.includes('account is frozen')) {
      return '账户已冻结，认领或注销可能仍在处理；如果处理停止，数据会保留。'
    }
    if (error.code && AUTH_ERROR_CODE_MESSAGES[error.code]) {
      return AUTH_ERROR_CODE_MESSAGES[error.code]
    }
    if (error.status === 429) {
      return '请求过于频繁，请稍后再试。'
    }
    const lower = error.message.toLowerCase()
    if (lower.includes('anonymous accounts are currently disabled')) return '当前暂未开放访客试用，请使用邮箱注册或登录。'
    if (lower.includes('invalid otp')) return AUTH_ERROR_CODE_MESSAGES.INVALID_OTP
    if (lower.includes('otp expired') || lower.includes('expired otp')) return AUTH_ERROR_CODE_MESSAGES.OTP_EXPIRED
    if (lower.includes('too many attempts')) return AUTH_ERROR_CODE_MESSAGES.TOO_MANY_ATTEMPTS
    if (lower.includes('invalid email or password')) return AUTH_ERROR_CODE_MESSAGES.INVALID_EMAIL_OR_PASSWORD
    if (lower.includes('email not verified')) return AUTH_ERROR_CODE_MESSAGES.EMAIL_NOT_VERIFIED
    return error.message
  }
  return error instanceof Error ? error.message : '操作失败，请稍后重试'
}

const OTP_RESEND_COOLDOWN_SECONDS = 60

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

function BrandLeafMark({ className = 'auth-leaf-mark' }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path
          d="M19.7 3.8c-7 .3-12.4 2.4-14.6 6.8-1.5 3 .1 6.1 3.2 6.4 4.9.5 9.1-4.7 11.4-13.2Z"
          fill="currentColor"
          fillOpacity="0.22"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M4.6 21c1.9-5.4 5.3-8.9 10.4-11.8"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
        />
      </svg>
    </span>
  )
}

function AuthForestArtwork() {
  return (
    <div className="auth-artwork" aria-hidden="true">
      <svg viewBox="0 0 360 176" fill="none">
        <defs>
          <linearGradient id="nb-canopy-a" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#d8e2b2" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#89a87c" stopOpacity="0.06" />
          </linearGradient>
          <linearGradient id="nb-canopy-b" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#c5d19c" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#5b7b5f" stopOpacity="0.08" />
          </linearGradient>
        </defs>
        {/* Subtle field-note coordinate lines */}
        <path d="M18 148H342" stroke="#dce4c8" strokeOpacity="0.2" strokeWidth="1" />
        <path d="M18 112H342" stroke="#dce4c8" strokeOpacity="0.08" strokeWidth="1" strokeDasharray="3 5" />
        <path d="M18 76H342" stroke="#dce4c8" strokeOpacity="0.08" strokeWidth="1" strokeDasharray="3 5" />

        {/* Cross-tree knowledge vines */}
        <path d="M84 96C118 68 144 64 180 76" stroke="#c5d19c" strokeOpacity="0.46" strokeWidth="1.25" strokeDasharray="4 4" />
        <path d="M180 76C216 58 242 64 278 90" stroke="#c5d19c" strokeOpacity="0.46" strokeWidth="1.25" strokeDasharray="4 4" />

        {/* Left Tree */}
        <circle cx="84" cy="96" r="32" fill="url(#nb-canopy-a)" stroke="#c5d19c" strokeOpacity="0.35" />
        <path d="M84 148V88M84 114L68 100M84 106L101 94" stroke="#d5deb8" strokeOpacity="0.72" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="68" cy="100" r="3.5" fill="#d8e2b2" />
        <circle cx="84" cy="86" r="4" fill="#edf2d6" />
        <circle cx="101" cy="94" r="3.5" fill="#c5d19c" />

        {/* Center Main Tree */}
        <circle cx="180" cy="76" r="42" fill="url(#nb-canopy-b)" stroke="#d8e2b2" strokeOpacity="0.45" />
        <path d="M180 148V64M180 104L154 84M180 92L206 74M180 80L164 62" stroke="#e9eed2" strokeOpacity="0.85" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="154" cy="84" r="4" fill="#d8e2b2" />
        <circle cx="180" cy="61" r="4.8" fill="#fcfaed" />
        <circle cx="206" cy="74" r="4" fill="#d8e2b2" />
        <circle cx="164" cy="62" r="3.2" fill="#c5d19c" />

        {/* Right Tree */}
        <circle cx="278" cy="92" r="30" fill="url(#nb-canopy-a)" stroke="#c5d19c" strokeOpacity="0.35" />
        <path d="M278 148V84M278 112L262 98M278 102L294 90" stroke="#d5deb8" strokeOpacity="0.72" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="262" cy="98" r="3.5" fill="#c5d19c" />
        <circle cx="278" cy="82" r="4" fill="#edf2d6" />
        <circle cx="294" cy="90" r="3.5" fill="#d8e2b2" />
      </svg>
    </div>
  )
}

function EyeIcon({ open }: { open: boolean }) {
  return open ? (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true">
      <path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx="10" cy="10" r="2.2" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  ) : (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true">
      <path d="M3 3l14 14M8.4 8.5a2.2 2.2 0 0 0 3.1 3.1M5.7 5.8C3.8 7 2.5 10 2.5 10s2.8 5 7.5 5c1.5 0 2.9-.5 4-1.2M14.6 11.9c1.6-1.1 2.9-1.9 2.9-1.9s-2.8-5-7.5-5c-.7 0-1.4.1-2 .3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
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

  if (state === 'loading') {
    return (
      <main className="auth-screen">
        <div className="auth-loading-card">
          <BrandLeafMark className="auth-leaf-mark auth-leaf-pulse" />
          <p role="status">正在检查登录状态…</p>
        </div>
      </main>
    )
  }
  if (state === 'signed-out') return <Navigate to="/auth" replace state={{ from: location.pathname }} />
  if (state === 'error') {
    return (
      <main className="auth-screen">
        <section className="auth-card auth-card-standalone">
          <div className="auth-brand-row">
            <BrandLeafMark />
            <span className="auth-brand">NoteBuddy</span>
          </div>
          <h1>暂时无法验证账户</h1>
          <p className="auth-error" role="alert">{error}</p>
          <div className="auth-stack-actions">
            <button className="auth-primary" type="button" onClick={() => window.location.reload()}>重试</button>
            <button className="auth-secondary" type="button" onClick={() => { setExpectedUserId(undefined); window.location.assign('/auth') }}>退出并重新登录</button>
          </div>
        </section>
      </main>
    )
  }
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
  const [showPassword, setShowPassword] = useState(false)
  const [otp, setOtp] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [signupCodePending, setSignupCodePending] = useState(false)
  const [signinCodePending, setSigninCodePending] = useState(false)
  const [resetCodePending, setResetCodePending] = useState(false)
  const [resendCooldown, setResendCooldown] = useState(0)
  const [allowAnonymous, setAllowAnonymous] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const from = (location.state as { from?: string } | null)?.from ?? '/'
  const sessionExpired = Boolean((location.state as { expired?: boolean } | null)?.expired)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const config = await authApi.publicConfig()
        if (active) setAllowAnonymous(config?.allowAnonymous === true)
      } catch { /* Keep guest sign-in hidden when policy cannot be read. */ }
    })()
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (resendCooldown <= 0) return
    const timer = window.setInterval(() => {
      setResendCooldown((seconds) => (seconds <= 1 ? 0 : seconds - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendCooldown])

  function changeMode(next: AuthMode) {
    setMode(next); setSignupCodePending(false); setSigninCodePending(false); setResetCodePending(false)
    setResendCooldown(0)
    setSignInMethod('password'); setOtp(''); setPassword(''); setNewPassword(''); setShowPassword(false); setShowNewPassword(false); setError(''); setNotice('')
  }

  function resetPendingChallenge() {
    setSignupCodePending(false); setSigninCodePending(false); setResetCodePending(false)
    setResendCooldown(0); setOtp(''); setError(''); setNotice('')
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
    setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS)
    setOtp('')
    setNotice(mode === 'forgot' || mode === 'signin'
      ? '如果该邮箱已注册，验证码将发送到邮箱（5 分钟内有效，最多可尝试 3 次）。'
      : '验证码已发送，请查收邮箱（5 分钟内有效，最多可尝试 3 次）。')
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
          setResendCooldown(OTP_RESEND_COOLDOWN_SECONDS)
          setNotice('验证码已发送，请查收邮箱并输入 6 位验证码（5 分钟内有效，最多可尝试 3 次）。')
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
  const modeKicker = mode === 'signin'
    ? (signInMethod === 'code' ? 'EMAIL OTP SIGN-IN' : 'ACCOUNT SIGN-IN')
    : mode === 'signup'
      ? (signupCodePending ? 'STEP 2 · VERIFY EMAIL' : 'STEP 1 · CREATE ACCOUNT')
      : (resetCodePending ? 'STEP 2 · SET NEW PASSWORD' : 'STEP 1 · VERIFY IDENTITY')

  return (
    <main className="auth-screen">
      <div className="auth-shell">
        <aside className="auth-showcase" aria-label="NoteBuddy 简介">
          <div className="auth-showcase-top">
            <div className="auth-showcase-brand">
              <BrandLeafMark className="auth-leaf-mark auth-leaf-mark-light" />
              <div>
                <strong>NoteBuddy</strong>
                <span>LEARNING GARDEN</span>
              </div>
            </div>
            <p className="auth-showcase-quote">让每份讲义，长成可追溯的知识森林。</p>
            <AuthForestArtwork />
          </div>
          <ul className="auth-pillars">
            <li>
              <span className="auth-pillar-dot" aria-hidden="true" />
              <div>
                <strong>结构化讲解笔记</strong>
                <p>课件解析、可编辑正文与原文证据一一锚定</p>
              </div>
            </li>
            <li>
              <span className="auth-pillar-dot" aria-hidden="true" />
              <div>
                <strong>知识森林与藤蔓关联</strong>
                <p>课程成树、笔记成枝，跨章节脉络清晰可见</p>
              </div>
            </li>
            <li>
              <span className="auth-pillar-dot" aria-hidden="true" />
              <div>
                <strong>独立账户与安全隔离</strong>
                <p>个人学习空间、多设备会话管理与访客无缝升级</p>
              </div>
            </li>
          </ul>
          <footer className="auth-showcase-foot">
            <span>White Field Notes · AI 学术笔记工作台</span>
          </footer>
        </aside>

        <section className="auth-card" aria-labelledby="auth-title">
          <div className="auth-card-header">
            <Link className="auth-brand" to="/">
              <BrandLeafMark className="auth-leaf-mark auth-leaf-mark-inline" />
              <span>NoteBuddy</span>
            </Link>
            <span className="auth-kicker">{modeKicker}</span>
          </div>
          <h1 id="auth-title">{mode === 'signin' ? '欢迎回来' : mode === 'signup' ? '创建账户' : '重置密码'}</h1>
          <p className="auth-subtitle">{mode === 'forgot'
            ? resetCodePending ? '输入邮件中的验证码并设置新密码。' : '输入注册邮箱，我们会发送密码重置验证码。'
            : mode === 'signup' ? signupCodePending ? `验证码已发送至 ${email}。` : '注册后使用邮箱验证码完成验证。'
            : signInMethod === 'code' ? '使用邮箱验证码快速登录。' : '登录后，你的课程和学习资料会安全地保存在个人账户中。'}</p>

          {sessionExpired && <p className="auth-notice" role="status">登录状态已过期，请重新登录。</p>}

          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            {mode === 'signup' && !signupCodePending && (
              <div className="auth-field">
                <label htmlFor="auth-name">昵称</label>
                <input
                  id="auth-name"
                  autoComplete="name"
                  placeholder="例如：林知行"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            )}

            <div className="auth-field">
              <div className="auth-field-head">
                <label htmlFor="auth-email">邮箱</label>
                {codePending && <span className="auth-field-pill">已锁定</span>}
              </div>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                readOnly={codePending}
              />
            </div>

            {mode === 'signup' && !signupCodePending && (
              <div className="auth-field">
                <label htmlFor="auth-signup-password">密码</label>
                <div className="auth-input-wrap">
                  <input
                    id="auth-signup-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="至少 8 位字符"
                    required
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showPassword} />
                  </button>
                </div>
              </div>
            )}

            {mode === 'signin' && signInMethod === 'password' && (
              <div className="auth-field">
                <label htmlFor="auth-signin-password">密码</label>
                <div className="auth-input-wrap">
                  <input
                    id="auth-signin-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="输入账户密码"
                    required
                    minLength={8}
                    maxLength={128}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showPassword} />
                  </button>
                </div>
              </div>
            )}

            {codePending && (
              <div className="auth-field auth-otp-field">
                <div className="auth-field-head">
                  <label htmlFor="auth-otp">6 位邮箱验证码</label>
                  <span className="auth-field-hint">5 分钟有效 · 限试 3 次</span>
                </div>
                <input
                  id="auth-otp"
                  className="auth-otp-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="• • • • • •"
                  pattern="[0-9]{6}"
                  minLength={6}
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </div>
            )}

            {mode === 'forgot' && resetCodePending && (
              <div className="auth-field">
                <label htmlFor="auth-reset-password">新密码</label>
                <div className="auth-input-wrap">
                  <input
                    id="auth-reset-password"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="至少 8 位新密码"
                    required
                    minLength={8}
                    maxLength={128}
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-eye-btn"
                    aria-label={showNewPassword ? '隐藏新密码' : '显示新密码'}
                    onClick={() => setShowNewPassword((prev) => !prev)}
                  >
                    <EyeIcon open={showNewPassword} />
                  </button>
                </div>
              </div>
            )}

            {error && <p className="auth-error" role="alert">{error}</p>}
            {notice && <p className="auth-notice" role="status">{notice}</p>}

            <button className="auth-primary" type="submit" disabled={busy}>
              {busy ? '处理中…' : mode === 'signup'
                ? signupCodePending ? '验证邮箱' : '注册并发送验证码'
                : mode === 'forgot' ? resetCodePending ? '重置密码' : '发送重置验证码'
                : signInMethod === 'code' ? signinCodePending ? '验证码登录' : '发送登录验证码' : '登录'}
            </button>
          </form>

          {codePending && (
            <div className="auth-otp-actions">
              <button className="auth-secondary" type="button" onClick={() => void resendCode()} disabled={busy || resendCooldown > 0}>
                {resendCooldown > 0 ? `重新发送验证码（${resendCooldown}s）` : '重新发送验证码'}
              </button>
              <button className="auth-secondary auth-secondary-ghost" type="button" onClick={() => resetPendingChallenge()} disabled={busy}>
                更换邮箱
              </button>
            </div>
          )}

          {mode === 'signin' && (
            <div className="auth-links">
              <button type="button" onClick={() => changeMode('forgot')}>忘记密码</button>
              <button type="button" onClick={() => changeMode('signup')}>创建账户</button>
            </div>
          )}
          {mode !== 'signin' && (
            <div className="auth-links auth-links-center">
              <button type="button" onClick={() => changeMode('signin')}>返回登录</button>
            </div>
          )}

          {mode === 'signin' && (
            <>
              <div className="auth-divider" aria-hidden="true"><span>更多方式</span></div>
              <div className="auth-alt-actions">
                <button
                  className="auth-secondary"
                  type="button"
                  onClick={() => { setSignInMethod(signInMethod === 'password' ? 'code' : 'password'); setSigninCodePending(false); setOtp(''); setError(''); setNotice('') }}
                  disabled={busy}
                >
                  {signInMethod === 'password' ? '改用邮箱验证码登录' : '改用密码登录'}
                </button>
                {allowAnonymous && (
                  <button className="auth-secondary auth-secondary-ghost" type="button" onClick={() => void continueAnonymously()} disabled={busy}>
                    先以访客身份使用
                  </button>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  )
}
export function VerifyEmailPage() {
  const location = useLocation()
  const error = new URLSearchParams(location.search).has('error')
  const message = error ? '邮箱验证未完成，请回到注册表单重新获取并输入验证码。' : '邮箱验证现已使用 6 位验证码，请返回注册表单继续。'
  return (
    <main className="auth-screen">
      <section className="auth-card auth-card-standalone">
        <div className="auth-brand-row">
          <BrandLeafMark />
          <span className="auth-brand">NoteBuddy</span>
        </div>
        <h1>邮箱验证</h1>
        <p className={error ? 'auth-error' : 'auth-notice'} role={error ? 'alert' : 'status'}>{message}</p>
        <Link className="auth-primary auth-link-button" to="/auth">前往登录</Link>
      </section>
    </main>
  )
}

export function ResetPasswordPage() {
  return (
    <main className="auth-screen">
      <section className="auth-card auth-card-standalone">
        <div className="auth-brand-row">
          <BrandLeafMark />
          <span className="auth-brand">NoteBuddy</span>
        </div>
        <h1>重置密码</h1>
        <p className="auth-subtitle">密码重置现使用邮箱验证码。请返回登录页，选择“忘记密码”继续。</p>
        <Link className="auth-primary auth-link-button" to="/auth">前往登录</Link>
      </section>
    </main>
  )
}

function sessionDeviceLabel(userAgent: string | null | undefined): string {
  if (!userAgent) return '设备信息不可用'
  const browser = /Edg\//.test(userAgent) ? 'Edge'
    : /Firefox\//.test(userAgent) ? 'Firefox'
      : /Chrome\//.test(userAgent) ? 'Chrome'
        : /Safari\//.test(userAgent) && !/Chrome\//.test(userAgent) ? 'Safari' : '浏览器未知'
  const platform = /Windows NT/.test(userAgent) ? 'Windows'
    : /Android/.test(userAgent) ? 'Android'
      : /iPhone|iPad|iPod/.test(userAgent) ? 'iOS'
        : /Mac OS X/.test(userAgent) ? 'macOS'
          : /Linux/.test(userAgent) ? 'Linux' : '系统未知'
  return `${platform} · ${browser}`
}

type AccountDraftState = { dirty: boolean; saving: boolean }
type AccountDraftSource = 'profile' | 'security' | 'settings' | 'ai'

function AccountIcon({ name }: { name: 'profile' | 'security' | 'settings' | 'ai' | 'storage' | 'logout' | 'password' | 'device' | 'claim' | 'delete' }) {
  const paths = {
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20v-1a7 7 0 0 1 14 0v1z" /></>,
    security: <><path d="M12 3 5 6v5c0 5 3 8 7 10 4-2 7-5 7-10V6z" /><path d="m9 12 2 2 4-4" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.1-1l1.5-1.2-1.6-2.8-1.8.7a7 7 0 0 0-1.7-1L15 4h-3l-.4 2.7a7 7 0 0 0-1.7 1l-1.8-.7L6.5 9.8 8 11a7 7 0 0 0 0 2l-1.5 1.2 1.6 2.8 1.8-.7a7 7 0 0 0 1.7 1L12 20h3l.4-2.7a7 7 0 0 0 1.7-1l1.8.7 1.6-2.8L18.9 13a7 7 0 0 0 .1-1z" /></>,
    ai: <><path d="m12 3 1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5L12 3Z" /><path d="m19 14 .8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14ZM5 15l.7 1.8L7.5 17l-1.8.7L5 19.5l-.7-1.8L2.5 17l1.8-.2L5 15Z" /></>,
    storage: <><ellipse cx="12" cy="6" rx="7" ry="3" /><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6" /></>,
    logout: <><path d="M10 4H5v16h5M14 8l4 4-4 4M8 12h10" /></>,
    password: <><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    device: <><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M8 21h8M12 17v4" /></>,
    claim: <><path d="M12 3v12M8 7l4-4 4 4" /><path d="M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5" /></>,
    delete: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></>,
  }
  return <svg className="account-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

export function AccountPage({ onClose, initialSection = 'menu', onDraftStateChange }: { onClose?: () => void; initialSection?: 'menu' | 'profile' | 'security' | 'settings'; onDraftStateChange?: (dirty: boolean, saving: boolean) => void } = {}) {
  const location = useLocation()
  const initialSecurityPane = initialSection === 'security' && new URLSearchParams(location.search).get('pane') === 'sessions'
    ? 'sessions'
    : 'overview'
  const [section, setSection] = useState<'menu' | 'profile' | 'security' | 'settings' | 'ai'>(initialSection)
  const [settingsReturnSection, setSettingsReturnSection] = useState<'menu' | 'profile' | 'security' | 'ai'>('menu')
  const [securityPane, setSecurityPane] = useState<'overview' | 'password' | 'sessions' | 'claim' | 'delete'>(initialSecurityPane)
  const [settingsMounted, setSettingsMounted] = useState(initialSection === 'settings')
  const [passwordBusy, setPasswordBusy] = useState(false)
  const draftStates = useRef<Partial<Record<AccountDraftSource, AccountDraftState>>>({})
  const summarizeDraft = useCallback((states: Partial<Record<AccountDraftSource, AccountDraftState>>) => ({
    dirty: Object.values(states).some((item) => item?.dirty),
    saving: Object.values(states).some((item) => item?.saving),
  }), [])
  const updateDraftSource = useCallback((source: AccountDraftSource, dirty: boolean, saving: boolean) => {
    draftStates.current[source] = { dirty, saving }
    const summary = summarizeDraft(draftStates.current)
    onDraftStateChange?.(summary.dirty, summary.saving)
  }, [onDraftStateChange, summarizeDraft])
  const handleSettingsDraft = useCallback((dirty: boolean, saving: boolean) => updateDraftSource('settings', dirty, saving), [updateDraftSource])
  const handleAiDraft = useCallback((dirty: boolean, saving: boolean) => updateDraftSource('ai', dirty, saving), [updateDraftSource])
  function confirmDiscard(message: string): boolean {
    const summary = summarizeDraft(draftStates.current)
    if (summary.saving) return false
    if (summary.dirty && !window.confirm(message)) return false
    return true
  }
  function clearDraftRegistry() {
    draftStates.current = {}
    onDraftStateChange?.(false, false)
  }
  function discardProfileDraft() {
    setEditingName(false)
    setEditingEmail(false)
    setNewEmail('')
    setDisplayName(session?.user.name ?? '')
    setAvatarFile(null)
    setAvatarPreview(null)
  }
  function discardSecurityDraft() {
    setCurrentPassword('')
    setNewPassword('')
    setDeletionConfirmed(false)
  }
  function leaveSecurityPane() {
    const summary = summarizeDraft(draftStates.current)
    if (summary.saving) return
    if (securityPane === 'password' && draftStates.current.security?.dirty && !window.confirm('密码修改尚未保存，确定放弃修改吗？')) return
    if (securityPane === 'password') discardSecurityDraft()
    setDeletionConfirmed(false)
    setSecurityPane('overview')
  }
  function leaveSettings() {
    if (!confirmDiscard('设置尚未保存，确定放弃修改吗？')) return
    updateDraftSource('settings', false, false)
    setSettingsMounted(false)
    setSection(settingsReturnSection)
  }
  function selectSection(next: 'profile' | 'security' | 'ai') {
    if (section === next) {
      if (next === 'security' && securityPane !== 'overview') leaveSecurityPane()
      return
    }
    const message = section === 'profile' ? '个人资料修改尚未保存，确定放弃修改吗？'
      : section === 'security' ? '账户安全信息尚未保存，确定放弃修改吗？'
        : section === 'ai' ? '模型服务配置尚未保存，确定放弃修改吗？'
          : '设置尚未保存，确定放弃修改吗？'
    if (!confirmDiscard(message)) return
    if (section === 'settings') {
      updateDraftSource('settings', false, false)
      setSettingsMounted(false)
    }
    if (section === 'profile') discardProfileDraft()
    if (section === 'security') discardSecurityDraft()
    setSection(next)
    if (next === 'security') setSecurityPane('overview')
  }
  const popupRef = useRef<HTMLElement>(null)
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    popupRef.current?.focus()
    function trapFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !popupRef.current) return
      const scope = popupRef.current.querySelector<HTMLElement>('[data-account-inner-dialog]') ?? popupRef.current
      const controls = Array.from(scope.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], select:not(:disabled), textarea:not(:disabled), summary')).filter(item => !item.closest('[hidden]') && (item.tagName === 'SUMMARY' || !item.closest('details:not([open])')) && item.getClientRects().length > 0)
      if (!controls.length) return
      const first = controls[0], last = controls[controls.length - 1]
      if (!controls.includes(document.activeElement as HTMLElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus() }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', trapFocus)
    return () => { document.removeEventListener('keydown', trapFocus); previous?.focus() }
  }, [])
  useEffect(() => { if (section === 'menu') popupRef.current?.focus(); else popupRef.current?.querySelector<HTMLElement>('.account-detail-header h2, .settings-panel-embedded h3')?.focus() }, [section, securityPane])
  const [session, setSession] = useState<AuthSession | null>(null)
  const [avatarFile, setAvatarFile] = useState<File | null>(null)
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null)
  const [avatarBusy, setAvatarBusy] = useState(false)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const [accountLoading, setAccountLoading] = useState(true)
  const [identity, setIdentity] = useState<PrincipalIdentity | null>(null)
  const [displayName, setDisplayName] = useState('')
  const [editingName, setEditingName] = useState(false)
  const [editingEmail, setEditingEmail] = useState(false)
  const [sessions, setSessions] = useState<Array<{ id: string; createdAt: string; expiresAt: string; userAgent?: string | null }>>([])
  const [sessionsState, setSessionsState] = useState<'idle' | 'loading' | 'ready' | 'stale' | 'error'>('idle')
  const [sessionsError, setSessionsError] = useState('')
  const sessionsRequestId = useRef(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [nameBusy, setNameBusy] = useState(false)
  const [verificationBusy, setVerificationBusy] = useState(false)
  const [claimPreview, setClaimPreview] = useState<Awaited<ReturnType<typeof authApi.previewAccountClaim>> | null>(null)
  const [claimBusy, setClaimBusy] = useState(false)
  const [pendingClaim, setPendingClaim] = useState<PendingClaim | null>(null)
  const [claimWaitExpired, setClaimWaitExpired] = useState(false)
  const [eventClaim, setEventClaim] = useState<{ status: string; errorCode: string | null } | null>(null)
  const [claimRejected, setClaimRejected] = useState(false)
  const claimStatusRequestInFlight = useRef(false)
  const [deletionConfirmed, setDeletionConfirmed] = useState(false)
  const profileDirty = Boolean(avatarFile)
    || (editingName && displayName.trim() !== (session?.user.name ?? ''))
    || (editingEmail && newEmail.trim() !== '')
  const profileSaving = nameBusy || emailBusy || avatarBusy
  const securityDirty = section === 'security' && securityPane === 'password' && Boolean(currentPassword || newPassword)
  const securitySaving = passwordBusy || claimBusy
  useEffect(() => { updateDraftSource('profile', profileDirty, profileSaving) }, [profileDirty, profileSaving, updateDraftSource])
  useEffect(() => { updateDraftSource('security', securityDirty, securitySaving) }, [securityDirty, securitySaving, updateDraftSource])
  useEffect(() => () => { onDraftStateChange?.(false, false) }, [onDraftStateChange])
  const navigate = useNavigate()
  const loadSessions = useCallback(async () => {
    const requestId = ++sessionsRequestId.current
    setSessionsState('loading')
    setSessionsError('')
    try {
      const result = await authApi.sessions()
      if (sessionsRequestId.current !== requestId) return
      setSessions(result)
      setSessionsState('ready')
    } catch (reason) {
      if (sessionsRequestId.current !== requestId) return
      if (reason instanceof ApiError && reason.status === 403 && reason.code === 'SESSION_NOT_FRESH') {
        setSessions([])
        setSessionsState('stale')
        setSessionsError(AUTH_ERROR_CODE_MESSAGES.SESSION_NOT_FRESH)
        return
      }
      setSessionsState('error')
      setSessionsError(messageOf(reason))
    }
  }, [])
  useEffect(() => {
    let active = true
    sessionsRequestId.current += 1
    setClaimPreview(null)
    setAccountLoading(true)
    setSessions([])
    setSessionsState('idle')
    setSessionsError('')
    void Promise.allSettled([authApi.session(), authApi.identity()]).then(async ([sessionResult, identityResult]) => {
      if (!active) return
      setAccountLoading(false)
      const current = sessionResult.status === 'fulfilled' ? sessionResult.value : null
      if (sessionResult.status === 'rejected') setError(messageOf(sessionResult.reason))
      else if (identityResult.status === 'rejected') setError(messageOf(identityResult.reason))
      setSession(current)
      setDisplayName(current?.user.name ?? '')
      if (identityResult.status === 'fulfilled') setIdentity(identityResult.value)
      setPendingClaim(readPendingClaim(current?.user.id))
      if (!current || current.user.isAnonymous || !current.user.emailVerified) return
      try {
        const availability = await authApi.accountClaimAvailability()
        if (!active || availability?.available !== true) return
        const preview = await authApi.previewAccountClaim()
        if (active) setClaimPreview(preview)
      } catch (reason) {
        // The authorization can expire between the two requests. Older gateways
        // also return 404 for availability, leaving the rest of the account usable.
        if (!active) return
        if (reason instanceof ApiError && (reason.status === 404 || reason.code === 'CLAIM_AUTHORIZATION_UNAVAILABLE')) {
          return
        }
        setError(messageOf(reason))
      }
    }).catch((reason) => { if (active) setError(messageOf(reason)) })
    return () => { active = false; sessionsRequestId.current += 1 }
  }, [location.key])
  useEffect(() => {
    if (section === 'security' && securityPane === 'sessions') {
      void loadSessions()
    }
  }, [section, securityPane, loadSessions])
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
  function handleSessionActionError(reason: unknown) {
    if (reason instanceof ApiError && reason.status === 403 && reason.code === 'SESSION_NOT_FRESH') {
      setSessions([])
      setSessionsState('stale')
      setSessionsError(AUTH_ERROR_CODE_MESSAGES.SESSION_NOT_FRESH)
      return
    }
    setError(messageOf(reason))
  }
  async function revoke(sessionId: string) {
    const isCurrent = sessionId === session?.session.id
    const prompt = isCurrent
      ? '退出当前登录后需要重新登录。确定继续吗？'
      : '退出此登录后，该会话需要重新验证。确定继续吗？'
    if (!window.confirm(prompt)) return
    try {
      setError(''); await authApi.revokeSession(sessionId)
      if (isCurrent) { clearPendingClaim(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload(); return }
      await loadSessions()
    } catch (reason) { handleSessionActionError(reason) }
  }
  async function revokeOtherSessions() {
    if (!window.confirm('将退出当前账户在其他浏览器或设备上的所有登录，当前登录会保留。确定继续吗？')) return
    try {
      await authApi.revokeOtherSessions()
      await loadSessions()
      setNotice('其他设备的会话已退出。')
    } catch (reason) { handleSessionActionError(reason) }
  }
  async function revokeAllSessions() {
    if (!window.confirm('将退出当前登录及其他所有登录，你需要重新登录。确定继续吗？')) return
    try { clearPendingClaim(); await authApi.revokeSessions(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() }
    catch (reason) { handleSessionActionError(reason) }
  }
  async function changePassword(event: FormEvent) {
    event.preventDefault(); if (passwordBusy) return; setError(''); setNotice(''); setPasswordBusy(true)
    try {
      await authApi.changePassword(currentPassword, newPassword)
      setCurrentPassword(''); setNewPassword('')
      if (sessionsState === 'ready') {
        void loadSessions()
      }
      setNotice('密码已更新，其他设备已退出。')
    }
    catch (reason) { setError(messageOf(reason)) }
    finally { setPasswordBusy(false) }
  }
  async function changeEmail(event: FormEvent) {
    event.preventDefault(); setError(''); setNotice(''); setEmailBusy(true)
    try {
      await authApi.changeEmail(newEmail.trim())
      setNewEmail('')
      setEditingEmail(false)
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
      setEditingName(false)
      window.dispatchEvent(new Event('notebuddy:profile-changed'))
      setNotice('资料已更新。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setNameBusy(false) }
  }
  useEffect(() => () => {
    if (avatarPreview) URL.revokeObjectURL(avatarPreview)
  }, [avatarPreview])
  async function saveAvatar() {
    if (!avatarFile || !session || session.user.isAnonymous || avatarBusy) return
    setAvatarBusy(true); setError(''); setNotice('')
    try {
      await authApi.uploadAvatar(avatarFile)
      setAvatarFile(null); setAvatarPreview(null)
      invalidateAccountAvatar(session.user.id)
      window.dispatchEvent(new Event('notebuddy:profile-changed'))
      setNotice('头像已更新。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setAvatarBusy(false) }
  }
  async function removeAvatar() {
    if (!session || session.user.isAnonymous || avatarBusy || !window.confirm('恢复为昵称首字母头像？')) return
    setAvatarBusy(true); setError(''); setNotice('')
    try {
      await authApi.deleteAvatar()
      setAvatarFile(null); setAvatarPreview(null)
      invalidateAccountAvatar(session.user.id)
      window.dispatchEvent(new Event('notebuddy:profile-changed'))
      setNotice('已恢复默认头像。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setAvatarBusy(false) }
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
  async function signOut() {
    const summary = summarizeDraft(draftStates.current)
    if (summary.saving || (summary.dirty && !window.confirm('设置尚未保存，确定放弃修改并退出登录吗？'))) return
    try { setError(''); await authApi.signOut(); clearPendingClaim(); await authApi.clearDesktopSession(); setExpectedUserId(undefined); navigate('/auth', { replace: true }); window.location.reload() } catch (reason) { setError(messageOf(reason)) }
  }
  async function beginClaim() {
    setError(''); setNotice(''); setClaimBusy(true); setClaimWaitExpired(false); setClaimRejected(false)
    try {
      await authApi.startAccountClaim()
      setNotice('升级授权已创建。保持当前账户有效，完成邮箱注册与验证后登录正式账户，再回到账户页面确认迁移。')
    } catch (reason) { setError(messageOf(reason)) }
    finally { setClaimBusy(false) }
  }
  async function confirmClaim() {
    if (!claimPreview?.ready) return
    setError(''); setNotice(''); setClaimBusy(true)
    try {
      const result = claimPreview.manifest_hash
        ? await authApi.confirmAccountClaim(claimPreview.manifest_hash)
        : await authApi.confirmAccountClaim()
      setIdentity(await authApi.identity())
      setNotice(result.status === 'delivered' ? '迁移已提交，正在安全转移资源。' : '迁移确认已排队，正在安全转移资源。')
      setClaimPreview(null)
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
    if (claimBusy || !deletionConfirmed || !session) return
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
  const displayInitial = (session?.user.name?.trim() || (accountLoading ? '…' : '?')).slice(0, 1).toUpperCase()
  const avatarUrl = useAccountAvatar(session?.user.isAnonymous ? null : session?.user.id)
  const storagePct = identity && identity.storage_bytes_limit > 0 ? Math.min(100, Math.round((identity.storage_bytes_used / identity.storage_bytes_limit) * 100)) : 0
  const formatStorage = (bytes: number) => bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(bytes % 1024 ** 3 === 0 ? 0 : 1)} GB`
    : `${Math.round(bytes / 1024 ** 2)} MB`

  return (
    <section ref={popupRef} tabIndex={-1} className={`account-workspace${section === 'menu' ? ' account-workspace-menu' : ''}`} role="dialog" aria-label="账户设置" aria-modal="true" onClick={(event) => event.stopPropagation()}>
      <nav className="account-menu" aria-label="账户菜单">
        <div className="account-menu-identity"><span className="account-avatar">{avatarUrl && <img src={avatarUrl} alt="" />}{!avatarUrl && displayInitial}</span><span><strong>{session?.user.name || (accountLoading ? '正在读取账户…' : '账户信息不可用')}</strong></span></div>
        <div className="account-menu-nav">
          <button className={section === 'profile' ? 'account-menu-active' : ''} type="button" aria-current={section === 'profile' ? 'page' : undefined} onClick={() => selectSection('profile')}><AccountIcon name="profile" />个人资料 <b aria-hidden="true">›</b></button>
          <button className={section === 'security' ? 'account-menu-active' : ''} type="button" aria-current={section === 'security' ? 'page' : undefined} onClick={() => selectSection('security')}><AccountIcon name="security" />账户安全 <b aria-hidden="true">›</b></button>
          <button className={section === 'settings' ? 'account-menu-active' : ''} type="button" aria-current={section === 'settings' ? 'page' : undefined} onClick={() => { setSettingsReturnSection(section === 'settings' ? 'menu' : section); setSettingsMounted(true); setSection('settings') }}><AccountIcon name="settings" />个性签名 <b aria-hidden="true">›</b></button>
          <button className={section === 'ai' ? 'account-menu-active' : ''} type="button" disabled={!session || session.user.isAnonymous} aria-current={section === 'ai' ? 'page' : undefined} onClick={() => selectSection('ai')}><AccountIcon name="ai" />AI 模型服务 <b aria-hidden="true">›</b></button>
          {identity?.role === 'admin' && identity.user_admin_enabled === true && <Link className="account-admin-entry" to="/admin/user-system" onClick={(event) => { const summary = summarizeDraft(draftStates.current); if (summary.saving || (summary.dirty && !window.confirm('设置尚未保存，确定放弃修改吗？'))) { event.preventDefault(); return } clearDraftRegistry(); onClose?.() }}>用户系统管理 ›</Link>}
        </div>
        <div className="account-menu-footer">
          <section className="account-menu-storage" aria-label="存储空间">
            <div><strong><AccountIcon name="storage" />存储空间</strong><span>{identity ? `${formatStorage(identity.storage_bytes_used)} / ${formatStorage(identity.storage_bytes_limit)}` : accountLoading ? '读取中…' : '暂不可用'}</span></div>
            <div className="account-quota-bar" role="progressbar" aria-label="存储空间使用比例" aria-valuemin={0} aria-valuemax={100} aria-valuenow={identity ? storagePct : undefined}><span style={{ width: `${storagePct}%` }} /></div>
            {!identity && !accountLoading && <small>存储数据未能加载</small>}
          </section>
          {section === 'menu' && error && <p className="auth-error account-popup-message" role="alert">{error}</p>}
          {section === 'menu' && notice && <p className="auth-notice account-popup-message" role="status">{notice}</p>}
          <button className="account-menu-signout" type="button" onClick={() => void signOut()}><AccountIcon name="logout" />退出登录</button>
        </div>
      </nav>
      <main className="account-detail">
      {section !== 'settings' && <header className="account-detail-header">
        <button className="account-menu-back" type="button" aria-label="返回账户菜单" onClick={() => setSection('menu')}>‹</button>
        {section === 'security' && securityPane !== 'overview' && <button className="account-detail-back" type="button" aria-label="返回安全选项" onClick={leaveSecurityPane}>‹</button>}
        <h2 tabIndex={-1}>{section === 'profile' ? '个人资料' : section === 'ai' ? 'AI 模型服务' : securityPane === 'overview' ? '账户安全' : securityPane === 'password' ? '修改密码' : securityPane === 'sessions' ? '设备与会话' : securityPane === 'delete' ? '注销账户' : '访客账户迁移'}</h2>
        <button className="account-close" type="button" aria-label="关闭账户设置" onClick={onClose ?? (() => navigate('/'))}>×</button>
      </header>}
      {settingsMounted && <div className="account-settings-host" hidden={section !== 'settings'}><SettingsPanel accountError={error} accountNotice={notice} backLabel={settingsReturnSection === 'menu' ? '返回账户菜单' : '返回上一页'} onClose={leaveSettings} onCloseAccount={onClose ?? (() => navigate('/'))} onDraftStateChange={handleSettingsDraft} /></div>}
      <div className="account-popup-body" hidden={section === 'settings'}>
      {section !== 'menu' && error && <p className="auth-error account-popup-message" role="alert">{error}</p>}
      {section !== 'menu' && notice && <p className="auth-notice account-popup-message" role="status">{notice}</p>}

      <section className="auth-card account-profile-card" hidden={section !== 'profile'}>
        <div className="account-profile-row account-avatar-row"><div><strong>头像</strong><span className="account-avatar account-profile-avatar" aria-hidden="true">{(avatarPreview || avatarUrl) ? <img src={avatarPreview || avatarUrl || undefined} alt="" /> : displayInitial}</span></div>{session && !session.user.isAnonymous && <button className="account-inline-action" type="button" disabled={avatarBusy} onClick={() => avatarInputRef.current?.click()}>修改头像</button>}</div>
        {!session?.user.isAnonymous && <section className="account-avatar-editor" aria-label="头像设置">
          <input ref={avatarInputRef} className="account-avatar-input" type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择头像图片" onChange={(event) => { const file = event.currentTarget.files?.[0] ?? null; if (file && file.size > 2 * 1024 * 1024) { setError('头像文件不能超过 2 MiB。'); event.currentTarget.value = ''; return } setError(''); setAvatarFile(file); setAvatarPreview(file ? URL.createObjectURL(file) : null) }} />
          {(avatarFile || avatarUrl) && <div className="account-avatar-actions">{avatarFile && <><button className="auth-primary" type="button" disabled={avatarBusy} onClick={() => void saveAvatar()}>{avatarBusy ? '正在保存…' : '保存头像'}</button><button className="account-inline-action" type="button" disabled={avatarBusy} onClick={() => { setAvatarFile(null); setAvatarPreview(null) }}>取消</button></>}{avatarUrl && <button className="account-inline-action" type="button" disabled={avatarBusy} onClick={() => void removeAvatar()}>恢复默认</button>}</div>}
        </section>}

        {editingName ? <form className="account-profile-row account-inline-edit" onSubmit={(event) => void updateName(event)}>
          <label htmlFor="account-edit-name">昵称</label><input id="account-edit-name" aria-label="新昵称" autoComplete="name" required maxLength={100} value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
          <button className="account-inline-action" aria-label="保存昵称" disabled={nameBusy || !displayName.trim()}>{nameBusy ? '保存中…' : '保存'}</button><button className="account-inline-action" type="button" disabled={nameBusy} onClick={() => { setDisplayName(session?.user.name ?? ''); setEditingName(false) }}>取消</button>
        </form> : <div className="account-profile-row"><div><strong>昵称</strong><span>{session?.user.name || (accountLoading ? '正在读取…' : '不可用')}</span></div><button disabled={!session} className="account-inline-action" type="button" onClick={() => setEditingName(true)}>编辑昵称</button></div>}

        {session && !session.user.isAnonymous && editingEmail ? <form className="account-profile-row account-inline-edit" onSubmit={(event) => void changeEmail(event)}>
          <label htmlFor="account-edit-email">电子邮箱</label><input id="account-edit-email" aria-label="新邮箱" aria-describedby="account-email-edit-hint" type="email" autoComplete="email" required maxLength={254} value={newEmail} onChange={(event) => setNewEmail(event.target.value)} />
          <button className="account-inline-action" disabled={emailBusy}>{emailBusy ? '发送中…' : '继续'}</button><button className="account-inline-action" type="button" disabled={emailBusy} onClick={() => { setNewEmail(''); setEditingEmail(false) }}>取消</button>
        </form> : <div className="account-profile-row"><div><strong>电子邮箱</strong><span className="account-email-value"><span className="account-email-address">{session?.user.isAnonymous ? '访客账户尚未绑定邮箱' : session?.user.email || '—'}</span>{session && !session.user.isAnonymous && <small className={session.user.emailVerified ? 'account-email-verified' : 'account-email-unverified'}>{session.user.emailVerified ? '已验证' : '尚未验证'}</small>}</span></div>{session && !session.user.isAnonymous && <button className="account-inline-action" type="button" onClick={() => setEditingEmail(true)}>更换邮箱</button>}</div>}
        {editingEmail && <p className="account-inline-edit-hint" id="account-email-edit-hint">需先确认当前邮箱，再验证新邮箱；验证完成前原邮箱保持有效。</p>}
        {session?.user.email && !session.user.isAnonymous && !session.user.emailVerified && (
          <button className="auth-secondary" type="button" disabled={verificationBusy} onClick={() => void resendVerification()}>
            {verificationBusy ? '正在发送…' : '重新发送验证验证码'}
          </button>
        )}


      </section>

      {section === 'ai' && <UserAIProvidersPanel onDraftStateChange={handleAiDraft} />}

      {section === 'security' && securityPane === 'overview' && <section className="account-security-overview" aria-label="账户安全">
        <div className="account-security-group">
          <h3>登录与安全</h3>
          <button className="account-security-entry" type="button" disabled={!session} onClick={() => setSecurityPane('password')}>
            <AccountIcon name="password" />
            <span className="account-security-copy"><strong>修改密码</strong><small>更新登录密码以保护账户安全</small></span>
            <span className="account-security-arrow" aria-hidden="true">›</span>
          </button>
          <button className="account-security-entry" type="button" onClick={() => setSecurityPane('sessions')}>
            <AccountIcon name="device" />
            <span className="account-security-copy"><strong>设备与会话</strong><small>{sessionsState === 'loading' ? '正在读取会话…' : sessionsState === 'stale' ? '需要重新登录后查看' : sessionsState === 'error' ? '会话读取失败' : sessionsState === 'ready' ? `${sessions.length} 个有效登录` : '查看和管理当前账户的登录设备'}</small></span>
            <span className="account-security-arrow" aria-hidden="true">›</span>
          </button>
        </div>
        <div className="account-security-group">
          <h3>账户管理</h3>
          {(session?.user.isAnonymous || claimPreview || pendingClaim) && <button className="account-security-entry account-claim-entry" type="button" onClick={() => setSecurityPane('claim')}>
            <AccountIcon name="claim" />
            <span className="account-security-copy"><strong>访客账户迁移</strong><small>将访客账户的学习数据迁移到正式账户</small></span>
            <span className="account-security-arrow" aria-hidden="true">›</span>
          </button>}
          <button className="account-security-entry account-delete-entry" type="button" disabled={!session} onClick={() => { setDeletionConfirmed(false); setSecurityPane('delete') }}>
            <AccountIcon name="delete" />
            <span className="account-security-copy"><strong>注销账户</strong><small>了解风险并申请注销</small></span>
            <span className="account-security-arrow" aria-hidden="true">›</span>
          </button>
        </div>
      </section>}
      {section === 'security' && securityPane === 'sessions' && <div className="account-sessions-panel">
        <p className="account-sessions-intro">查看当前账户的有效登录状态。撤销后，对应登录需要重新验证。</p>
        <section aria-label="有效登录列表">
          <ul className="auth-session-list">
            {[...sessions].sort((left, right) => Number(right.id === session?.session.id) - Number(left.id === session?.session.id)).map((item) => (
              <li key={item.id} className={item.id === session?.session.id ? 'auth-session-current' : undefined}>
                <span className="account-session-info">
                  <strong>{item.id === session?.session.id ? '当前登录' : '其他登录'}</strong>
                  <small>{item.id === session?.session.id ? '此浏览器正在使用' : sessionDeviceLabel(item.userAgent)}</small>
                  <small>登录时间　{new Date(item.createdAt).toLocaleString()}</small>
                  <small>有效至　{new Date(item.expiresAt).toLocaleString()}</small>
                </span>
                <button type="button" aria-label="撤销此登录" disabled={sessionsState !== 'ready'} onClick={() => void revoke(item.id)}>退出</button>
              </li>
            ))}
          </ul>
          {sessionsState === 'loading' && <p className="auth-subtitle">正在读取会话…</p>}
          {sessionsState === 'stale' && (
            <div className="account-ai-warning" role="status">
              <p>为了保护账户安全，查看和管理登录设备前需要重新登录。你的其他账户功能仍可正常使用。</p>
              <button className="auth-primary" type="button" onClick={() => navigate('/auth', { state: { from: '/account?section=security&pane=sessions' } })}>重新登录</button>
            </div>
          )}
          {sessionsState === 'error' && (
            <div className="account-ai-load-error" role="alert">
              <span>{sessionsError || '会话读取失败'}</span>
              <button type="button" onClick={() => void loadSessions()}>重试</button>
            </div>
          )}
          {sessionsState === 'ready' && sessions.length === 0 && <p className="auth-subtitle">暂无会话信息</p>}
          <div className="account-session-actions">
            <button className="auth-secondary" type="button" disabled={!session || sessionsState !== 'ready'} onClick={() => void revokeOtherSessions()}>退出其他设备</button>
            <button className="auth-danger" type="button" disabled={!session || sessionsState !== 'ready'} onClick={() => void revokeAllSessions()}>退出所有设备</button>
          </div>
        </section>

      </div>}
      {section === 'security' && securityPane === 'password' && <section className="auth-card account-security-card">
        {!session ? <p className="auth-subtitle">账户信息尚未加载。</p> : session.user.isAnonymous ? <p className="auth-subtitle">访客账户尚未设置登录密码。</p> : (
            <form className="auth-form" onSubmit={(event) => void changePassword(event)}>
              <label>
                当前密码
                <input type="password" autoComplete="current-password" required value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} />
              </label>
              <label>
                新密码
                <input type="password" autoComplete="new-password" minLength={8} maxLength={128} required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} />
              </label>
              <button className="auth-primary" disabled={passwordBusy}>{passwordBusy ? '正在更新…' : '更新密码并退出其他设备'}</button>
            </form>
        )}
      </section>}

      {section === 'security' && securityPane === 'delete' && <section className="account-delete-confirm">
        <p>注销后将停用当前账户，并清理可删除的关联数据；此操作不可撤销。</p>
        <label className="auth-delete-confirm"><input type="checkbox" checked={deletionConfirmed} onChange={(event) => setDeletionConfirmed(event.target.checked)} />我已了解注销风险</label>
        <button className="auth-danger" type="button" disabled={!session || claimBusy || !deletionConfirmed} onClick={() => void deleteAccount()}>{claimBusy ? '正在提交注销…' : '申请注销账户'}</button>
      </section>}

      {section === 'security' && securityPane === 'claim' && <section className="auth-card account-security-card">
        {claimStatus && (
          <p className={claimStatus === 'completed' ? 'auth-notice' : claimStatus === 'blocked' ? 'auth-error' : 'auth-subtitle'} role="status">
            账户迁移状态：{({ pending: '已提交，等待处理', frozen: '访客账户已冻结', transferring: '正在转移资源', reconciled: '正在核对迁移结果', completed: '迁移完成', failed_retryable: '迁移遇到暂时问题，系统将自动重试', blocked: '迁移失败，账户已冻结，数据仍保留' } as Record<string, string>)[claimStatus] ?? claimStatus}
            {claimErrorCode ? `（${claimErrorCode}）` : ''}
          </p>
        )}
        {claimRejected && (
          <p className="auth-error" role="status">迁移事件已被网关拒绝，未产生任何迁移。本次迁移未开始，请返回访客账户重新发起。</p>
        )}
        {claimWaitExpired && pendingClaim && (
          <>
            <p className="auth-error" role="status">迁移仍在处理中，自动查询已暂停。你可以手动重新查询服务器状态。</p>
            <button className="auth-secondary" type="button" disabled={claimBusy} onClick={() => void refreshClaimStatus()}>重新查询迁移状态</button>
          </>
        )}
        {session?.user.isAnonymous ? (
          <>
            <p className="auth-subtitle">这是一个独立的访客账户。课程、笔记和文件保存在此账户下；会话过期不会立即清除账户数据。</p>
            <button className="auth-primary" type="button" disabled={claimBusy} onClick={() => void beginClaim()}>{claimBusy ? '正在创建授权…' : '升级并保留学习数据'}</button>
          </>
        ) : claimPreview ? (
          <>
            <p className="auth-subtitle">确认后，系统会冻结访客账户并将预览中的资源转移到当前已验证账户。</p>
            <div className="account-claim-preview">
              <p>{claimPreview.ready ? '资源已核对，可以迁移。' : '当前资源需要处理后才能迁移。'} · 共 {claimPreview.total_bytes.toLocaleString()} 字节</p>
              <ul>
                {Object.entries(claimPreview.resource_counts).map(([name, count]) => <li key={name}>{name}：{count}</li>)}
              </ul>
              {claimPreview.conflict_codes.length > 0 && <p className="auth-error">待处理事项：{claimPreview.conflict_codes.join('、')}</p>}
              <button className="auth-primary" type="button" disabled={claimBusy || !claimPreview.ready} onClick={() => void confirmClaim()}>{claimBusy ? '正在确认…' : '确认迁移资源'}</button>
            </div>
          </>
        ) : (
          <p className="auth-subtitle">当前没有可确认的访客账户迁移。</p>
        )}
      </section>}
      </div>
      </main>
    </section>
  )
}
