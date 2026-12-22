/**
 * NoteBuddy Gateway（ADR-0020）。
 *
 * 唯一公网入口：Better Auth 判定主体 → 注入内部凭据 → 流式转发到 FastAPI。
 * 认证不可用返回 503，未认证返回 401，不降级为游客。
 */

import express, { type NextFunction, type Request, type Response } from 'express'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'

import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'

import { consumePostgresSlidingRateLimit, createAuth, startRateLimitPruning, type Auth } from './auth/server.js'
import {
  ClaimAuthorizationError,
  confirmClaimAuthorization,
  createClaimAuthorization,
  getClaimPreviewAuthorization,
  getConfirmedClaimEvent,
  type AuthDatabase,
} from './auth/claim-authorization.js'
import { startClaimOutboxWorker } from './auth/claim-outbox.js'
import { startAccountDeletionWorker, verificationIdentifiersForEmail } from './auth/account-deletion.js'
import { checkAuthDatabase } from './auth/migrate.js'
import { loadConfig, type GatewayConfig } from './config.js'
import { buildRequestIdentityHeaders, type Principal } from './identity/resolve.js'
import { collectResponseHeaders, sanitizeRequestHeaders } from './proxy/backend.js'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CLAIM_AUTH_COOKIE = 'nb_claim_authorization'
const CLAIM_AUTH_COOKIE_PATH = '/api/v1/account/claims'
const SIGNUP_BINDING_COOKIE = 'nb_signup_binding'
const SIGNUP_BINDING_COOKIE_PATH = '/api/auth/email-otp'
const SIGNUP_BINDING_TTL_MS = 15 * 60 * 1000
const SANITIZED_AUTH_RESPONSE_PATHS = new Set([
  '/api/auth/get-session',
  '/api/auth/sign-in/email',
  '/api/auth/sign-in/email-otp',
  '/api/auth/sign-in/anonymous',
  '/api/auth/sign-up/email',
  '/api/auth/email-otp/verify-email',
])
const OPERATOR_ONLY_PATHS = new Set([
  '/api/v1/settings', '/api/v1/web-search/status', '/api/v1/config/status',
  '/api/v1/config/check/deepseek', '/api/v1/config/check/embedding', '/api/v1/config/check/tavily',
  '/api/v1/config/test-connectivity', '/api/v1/config/test-vision-capability',
  '/api/v1/config/diagnostics', '/api/v1/config/provider-calls',
])

function authSessionFailureStatus(error: unknown): number {
  if (!error || typeof error !== 'object' || !('statusCode' in error)) return 503
  const statusCode = (error as { statusCode?: unknown }).statusCode
  return typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500 ? statusCode : 503
}

function sendDeviceSessionError(res: Response, error: unknown): void {
  const status = authSessionFailureStatus(error)
  const body = error && typeof error === 'object' && 'body' in error ? error.body : null
  if (status === 403 && body && typeof body === 'object' && 'code' in body && body.code === 'SESSION_NOT_FRESH') {
    res.status(403).json({
      detail: { code: 'SESSION_NOT_FRESH', message: '为了保护账户安全，请重新登录后管理登录设备。' },
    })
    return
  }
  if (status === 503) console.error('[gateway] device session service unavailable')
  const detail = status === 401 ? 'session unavailable'
    : status === 403 ? 'access denied'
      : status === 503 ? 'authentication unavailable' : 'session request rejected'
  res.status(status).json({ detail })
}

function readCookieValue(req: Request, cookieName: string, maxLength = 256): string | null {
  const cookieHeader = req.headers.cookie
  if (!cookieHeader) return null
  for (const cookie of cookieHeader.split(';')) {
    const separator = cookie.indexOf('=')
    if (separator < 0 || cookie.slice(0, separator).trim() !== cookieName) continue
    try {
      const value = decodeURIComponent(cookie.slice(separator + 1).trim())
      return value && value.length <= maxLength ? value : null
    } catch {
      return null
    }
  }
  return null
}

function readClaimAuthorizationCookie(req: Request): string | null {
  return readCookieValue(req, CLAIM_AUTH_COOKIE, 128)
}

function signupBindingCookieOptions(req: Request, config: GatewayConfig) {
  const secure = config.deploymentMode === 'shared' || req.headers.origin === 'app://notebuddy'
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' as const : 'lax' as const,
    path: SIGNUP_BINDING_COOKIE_PATH,
  }
}

function signSignupBinding(secret: string, userId: string, normalizedEmail: string): string {
  const mac = createHmac('sha256', secret)
    .update(`signup-binding-v1.${userId}.${normalizedEmail}`)
    .digest('hex')
  return `${userId}.${mac}`
}

function verifySignupBinding(secret: string, raw: string, normalizedEmail: string): string | null {
  const dot = raw.lastIndexOf('.')
  if (dot <= 0) return null
  const userId = raw.slice(0, dot)
  const suppliedMac = raw.slice(dot + 1)
  if (!userId || !/^[0-9a-f]{64}$/.test(suppliedMac)) return null
  const expectedMac = createHmac('sha256', secret)
    .update(`signup-binding-v1.${userId}.${normalizedEmail}`)
    .digest('hex')
  const a = Buffer.from(suppliedMac, 'hex')
  const b = Buffer.from(expectedMac, 'hex')
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  return userId
}

function enforceExpectedUserId(req: Request, res: Response, actualUserId: string): boolean {
  const expectedUserId = req.headers['x-expected-user-id']
  if (typeof expectedUserId === 'string' && expectedUserId !== actualUserId) {
    res.setHeader('Cache-Control', 'no-store')
    res.status(409).json({
      detail: { code: 'ACCOUNT_CHANGED', message: 'account changed; reload before retrying' },
    })
    return false
  }
  return true
}

function trustedClientIp(req: Request, config: GatewayConfig): string {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && isIP(forwarded.trim())) return forwarded.trim()
  }
  return req.socket.remoteAddress || '127.0.0.1'
}

function sanitizeAuthJsonPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const record = { ...(payload as Record<string, unknown>) }
  delete record.token
  if (record.session && typeof record.session === 'object' && !Array.isArray(record.session)) {
    const session = { ...(record.session as Record<string, unknown>) }
    delete session.token
    record.session = session
  }
  return record
}

async function invokeBetterAuth(
  auth: Auth,
  config: GatewayConfig,
  req: Request,
  rawBody?: string,
): Promise<globalThis.Response> {
  const headers = fromNodeHeaders(req.headers)
  headers.delete('x-forwarded-for')
  headers.delete('x-real-ip')
  headers.delete('cf-connecting-ip')
  headers.set('x-nb-client-ip', trustedClientIp(req, config))
  if (rawBody !== undefined) {
    headers.delete('content-length')
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  }
  const url = `${config.authBaseUrl.replace(/\/+$/, '')}${req.originalUrl}`
  const init: RequestInit = {
    method: req.method,
    headers,
  }
  if (rawBody !== undefined && !['GET', 'HEAD'].includes(req.method)) {
    init.body = rawBody
  }
  return auth.handler(new globalThis.Request(url, init))
}

async function sendBetterAuthResponse(
  res: Response,
  upstream: globalThis.Response,
  sanitizeJson: boolean,
  extraCookies: string[] = [],
): Promise<void> {
  res.status(upstream.status)
  const setCookies = [...upstream.headers.getSetCookie(), ...extraCookies]
  if (setCookies.length > 0) res.setHeader('Set-Cookie', setCookies)
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase()
    if (lower === 'set-cookie' || lower === 'content-length' || lower === 'transfer-encoding') return
    res.setHeader(name, value)
  })
  res.setHeader('Cache-Control', 'no-store')
  const contentType = upstream.headers.get('content-type') ?? ''
  if (sanitizeJson && contentType.includes('application/json')) {
    const text = await upstream.text()
    if (!text.trim()) {
      res.end()
      return
    }
    try {
      const parsed = JSON.parse(text)
      res.json(sanitizeAuthJsonPayload(parsed))
      return
    } catch {
      res.send(text)
      return
    }
  }
  const buffer = Buffer.from(await upstream.arrayBuffer())
  res.send(buffer)
}

async function prepareFreshEmailSignUp(
  db: AuthDatabase,
  normalizedEmail: string,
): Promise<'proceed' | 'already_verified'> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const found = await client.query<{
      id: string
      email: string
      email_verified: boolean
      is_anonymous: boolean | null
    }>(
      `SELECT "id", "email", "emailVerified" AS email_verified, "isAnonymous" AS is_anonymous
       FROM "user"
       WHERE lower("email") = $1
       FOR UPDATE`,
      [normalizedEmail],
    )
    const existing = found.rows[0]
    if (!existing) {
      await client.query('COMMIT')
      return 'proceed'
    }
    if (existing.email_verified === true) {
      await client.query('COMMIT')
      return 'already_verified'
    }
    if (existing.is_anonymous === true) {
      await client.query('COMMIT')
      return 'already_verified'
    }
    // Remove unverified pre-registration state so a prior actor's password or
    // OTP can never be activated by the real mailbox owner.
    const identifiers = verificationIdentifiersForEmail(existing.email)
    await client.query('DELETE FROM "session" WHERE "userId" = $1', [existing.id])
    await client.query('DELETE FROM "account" WHERE "userId" = $1', [existing.id])
    await client.query(
      'DELETE FROM "verification" WHERE lower("identifier") = ANY($1::text[])',
      [identifiers.map((item) => item.toLowerCase())],
    )
    await client.query('DELETE FROM "user" WHERE "id" = $1', [existing.id])
    await client.query('COMMIT')
    return 'proceed'
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

function claimCookieOptions(req: Request, config: GatewayConfig) {
  const secure = config.deploymentMode === 'shared' || req.headers.origin === 'app://notebuddy'
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' as const : 'lax' as const,
    path: CLAIM_AUTH_COOKIE_PATH,
  }
}

function setClaimAuthorizationCookie(
  req: Request, res: Response, config: GatewayConfig, authorizationId: string, expiresAt: Date,
): void {
  res.cookie(CLAIM_AUTH_COOKIE, authorizationId, {
    ...claimCookieOptions(req, config),
    expires: expiresAt,
  })
}

function clearClaimAuthorizationCookie(req: Request, res: Response, config: GatewayConfig): void {
  res.clearCookie(CLAIM_AUTH_COOKIE, claimCookieOptions(req, config))
}

export function createApp(config: GatewayConfig, auth: Auth, authDatabase?: AuthDatabase): express.Express {
  const app = express()
  app.disable('x-powered-by')

  // Persistent PostgreSQL (with memory fallback) rate-limit helper used BEFORE
  // destructive signup cleanup or Better Auth OTP rotation so abusive/invalid
  // requests never invalidate an existing pending registration or active OTP.
  const preLimitBuckets = new Map<string, number[]>()
  const consumeWindow = async (key: string, windowMs: number, max: number): Promise<boolean> => {
    if (authDatabase) {
      return consumePostgresSlidingRateLimit(authDatabase, `pre:${key}`, windowMs, max)
    }
    const now = Date.now()
    const recent = (preLimitBuckets.get(key) ?? []).filter((ts) => now - ts < windowMs)
    if (recent.length >= max) {
      preLimitBuckets.set(key, recent)
      return false
    }
    recent.push(now)
    preLimitBuckets.set(key, recent)
    if (preLimitBuckets.size > 4096) {
      for (const [bucketKey, timestamps] of preLimitBuckets) {
        if (timestamps.every((ts) => now - ts >= windowMs)) preLimitBuckets.delete(bucketKey)
      }
    }
    return true
  }

  let publicPolicyCache: { allowAnonymous: boolean; expiresAt: number } | null = null
  const fetchAnonymousPolicy = async (): Promise<{ ok: boolean; allowAnonymous: boolean }> => {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', config.internalSecret)
      .update(`anonymous-policy-v1.${timestamp}`)
      .digest('hex')
    const policy = await fetch(`${config.backendUrl}/api/v1/internal/user-system/anonymous-policy`, {
      headers: {
        'x-nb-policy-timestamp': timestamp,
        'x-nb-policy-signature': signature,
      },
      signal: AbortSignal.timeout(5_000),
    })
    if (!policy.ok) return { ok: false, allowAnonymous: false }
    const value = await policy.json() as { allow_anonymous?: unknown }
    return { ok: true, allowAnonymous: value.allow_anonymous === true }
  }

  app.get('/api/auth/public-config', async (_req: Request, res: Response) => {
    const now = Date.now()
    if (publicPolicyCache && publicPolicyCache.expiresAt > now) {
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ allowAnonymous: publicPolicyCache.allowAnonymous })
      return
    }
    try {
      const result = await fetchAnonymousPolicy()
      if (result.ok) {
        publicPolicyCache = { allowAnonymous: result.allowAnonymous, expiresAt: now + 10_000 }
      }
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ allowAnonymous: result.ok ? result.allowAnonymous : false })
    } catch {
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ allowAnonymous: false })
    }
  })

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin
    if (origin) {
      if (!config.allowedOrigins.includes(origin)) {
        res.status(403).json({ detail: 'origin not allowed' })
        return
      }
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Access-Control-Allow-Credentials', 'true')
      res.setHeader('Vary', 'Origin')
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Idempotency-Key, X-Upload-Batch-ID, Range, If-Match, If-None-Match, If-Modified-Since, If-Unmodified-Since, If-Range, X-Expected-User-Id',
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
    } else if (UNSAFE_METHODS.has(req.method) && !config.allowMissingOrigin) {
      // Better Auth 对缺失 Origin 的请求是放行的（DEV-009），因此在这里补上拒绝。
      res.status(403).json({ detail: 'origin required' })
      return
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end()
      return
    }
    next()
  })

  app.get('/healthz', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'notebuddy-gateway' })
  })

  // Keep raw Better Auth session tokens inside Gateway; browser callers work by session ID.
  app.get('/api/auth/list-sessions', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      const headers = fromNodeHeaders(req.headers)
      if (req.headers['x-expected-user-id'] !== undefined) {
        const current = await auth.api.getSession({ headers })
        if (!current?.user || !current.session) {
          res.status(401).json({ detail: 'session unavailable' })
          return
        }
        if (!enforceExpectedUserId(req, res, current.user.id)) return
      }
      const sessions = await auth.api.listSessions({ headers })
      res.json(sessions.map(({ id, createdAt, expiresAt, userAgent }) => ({ id, createdAt, expiresAt, userAgent })))
    } catch (error) {
      sendDeviceSessionError(res, error)
    }
  })
  app.post('/api/auth/revoke-session', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store')
    const sessionId = req.body?.sessionId
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
      res.status(400).json({ detail: 'session ID is required' })
      return
    }
    try {
      const headers = fromNodeHeaders(req.headers)
      const current = await auth.api.getSession({ headers })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'session unavailable' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      const sessions = await auth.api.listSessions({ headers })
      const target = sessions.find((session) => session.id === sessionId)
      if (!target) {
        res.json({ status: true })
        return
      }
      const result = await auth.api.revokeSession({
        headers,
        body: { token: target.token },
        returnHeaders: true,
      })
      const cookies = result.headers.getSetCookie()
      if (cookies.length > 0) res.setHeader('Set-Cookie', cookies)
      res.json(result.response)
    } catch (error) {
      sendDeviceSessionError(res, error)
    }
  })

  app.post('/api/v1/account/claims/authorize', express.json({ limit: '4kb' }), async (req, res) => {
    if (!authDatabase) {
      res.status(503).json({ detail: 'claim authorization storage is unavailable' })
      return
    }
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      if (!(current.user as { isAnonymous?: boolean }).isAnonymous) {
        res.status(403).json({ detail: 'only an anonymous account can start a claim' })
        return
      }
      const authorization = await createClaimAuthorization(
        authDatabase,
        current.user.id,
        current.session.id,
      )
      setClaimAuthorizationCookie(req, res, config, authorization.id, authorization.expiresAt)
      res.setHeader('Cache-Control', 'no-store')
      res.status(201).json({
        expiresAt: authorization.expiresAt.toISOString(),
      })
    } catch (error) {
      if (error instanceof ClaimAuthorizationError) {
        res.status(error.statusCode).json({ detail: error.message })
        return
      }
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to create account-claim authorization:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'authentication unavailable' })
    }
  })

  app.get('/api/v1/account/claims/availability', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      const authorizationId = readClaimAuthorizationCookie(req)
      if (!authorizationId || (current.user as { isAnonymous?: boolean }).isAnonymous || !current.user.emailVerified) {
        res.json({ available: false })
        return
      }
      if (!authDatabase) {
        res.status(503).json({ detail: 'claim authorization storage is unavailable' })
        return
      }
      await getClaimPreviewAuthorization(authDatabase, authorizationId, current.user.id, current.session.id)
      res.json({ available: true })
    } catch (error) {
      if (error instanceof ClaimAuthorizationError && [403, 404, 409].includes(error.statusCode)) {
        res.json({ available: false })
        return
      }
      const status = authSessionFailureStatus(error)
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'claim availability unavailable' })
    }
  })

  app.post('/api/v1/account/claims/preview', express.json({ limit: '4kb' }), async (req, res) => {
    if (!authDatabase) {
      res.status(503).json({ detail: 'claim authorization storage is unavailable' })
      return
    }
    const authorizationId = readClaimAuthorizationCookie(req)
    if (!authorizationId) {
      res.setHeader('Cache-Control', 'no-store')
      res.status(404).json({ detail: 'claim authorization not found' })
      return
    }
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      if ((current.user as { isAnonymous?: boolean }).isAnonymous || !current.user.emailVerified) {
        res.status(403).json({ detail: 'a verified registered account is required' })
        return
      }
      const authorization = await getClaimPreviewAuthorization(
        authDatabase,
        authorizationId,
        current.user.id,
        current.session.id,
      )
      const body = JSON.stringify({
        source_owner_id: authorization.sourceUserId,
        target_owner_id: current.user.id,
      })
      const timestamp = String(Math.floor(Date.now() / 1000))
      const signature = createHmac('sha256', config.internalSecret)
        .update(`account-claim-preview-v1.${timestamp}.${body}`)
        .digest('hex')
      const target = `${config.backendUrl}/api/v1/internal/account-claims/preview`
      const upstream = await fetch(target, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...buildRequestIdentityHeaders(config.internalSecret, { id: current.user.id, kind: 'user' }, 'POST', target),
          'x-nb-claim-timestamp': timestamp,
          'x-nb-claim-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      })
      res.setHeader('Cache-Control', 'no-store')
      if (!upstream.ok && upstream.status >= 500) {
        res.status(503).json({ detail: 'claim preview is temporarily unavailable' })
        return
      }
      const payload = await upstream.json().catch(() => null) as { detail?: unknown } | null
      if (!upstream.ok) {
        res.status(upstream.status).json({
          detail: typeof payload?.detail === 'string' ? payload.detail : 'claim preview was rejected',
        })
        return
      }
      res.status(200).json(payload)
    } catch (error) {
      if (error instanceof ClaimAuthorizationError) {
        if (error.statusCode === 404 || error.statusCode === 409) {
          clearClaimAuthorizationCookie(req, res, config)
        }
        const detail = error.statusCode === 409
          ? { code: 'CLAIM_AUTHORIZATION_UNAVAILABLE', message: error.message }
          : error.message
        res.status(error.statusCode).json({ detail })
        return
      }
      if (error instanceof Error && error.name === 'TimeoutError') {
        res.status(503).json({ detail: 'claim preview timed out' })
        return
      }
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to preview account claim:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'claim preview unavailable' })
    }
  })

  app.post('/api/v1/account/claims/confirm', express.json({ limit: '4kb' }), async (req, res) => {
    if (!authDatabase) {
      res.status(503).json({ detail: 'claim authorization storage is unavailable' })
      return
    }
    const authorizationId = readClaimAuthorizationCookie(req)
    if (!authorizationId) {
      res.setHeader('Cache-Control', 'no-store')
      res.status(404).json({ detail: 'claim authorization not found' })
      return
    }
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      if ((current.user as { isAnonymous?: boolean }).isAnonymous || !current.user.emailVerified) {
        res.status(403).json({ detail: 'a verified registered account is required' })
        return
      }
      // A retry after a lost response still carries the one-time cookie but the
      // authorization is already consumed. Return the original outbox event so
      // the retry is idempotent instead of failing the pending-only pre-checks.
      const confirmed = await getConfirmedClaimEvent(
        authDatabase, authorizationId, current.user.id,
      )
      if (confirmed) {
        res.setHeader('Cache-Control', 'no-store')
        clearClaimAuthorizationCookie(req, res, config)
        res.status(202).json({ eventId: confirmed.id, status: confirmed.status })
        return
      }
      const authorization = await getClaimPreviewAuthorization(
        authDatabase, authorizationId, current.user.id, current.session.id,
      )
      const body = JSON.stringify({ source_owner_id: authorization.sourceUserId, target_owner_id: current.user.id })
      const timestamp = String(Math.floor(Date.now() / 1000))
      const signature = createHmac('sha256', config.internalSecret)
        .update(`account-claim-preview-v1.${timestamp}.${body}`).digest('hex')
      const target = `${config.backendUrl}/api/v1/internal/account-claims/preview`
      const upstream = await fetch(target, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...buildRequestIdentityHeaders(config.internalSecret, { id: current.user.id, kind: 'user' }, 'POST', target),
          'x-nb-claim-timestamp': timestamp,
          'x-nb-claim-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      })
      if (!upstream.ok) {
        res.status(upstream.status >= 500 ? 503 : upstream.status)
          .json({ detail: 'claim preview could not be verified' })
        return
      }
      const preview = await upstream.json() as {
        source_version: number; target_version: number; manifest_version: number
        manifest_hash: string; ready: boolean
      }
      if (!preview.ready) {
        res.status(409).json({ detail: 'some resources need attention before they can be claimed' })
        return
      }
      const expectedManifestHash = typeof req.body?.expected_manifest_hash === 'string'
        ? req.body.expected_manifest_hash.trim()
        : ''
      if (expectedManifestHash && preview.manifest_hash !== expectedManifestHash) {
        res.setHeader('Cache-Control', 'no-store')
        res.status(409).json({ detail: '资源清单已变化，请刷新预览后重新确认迁移' })
        return
      }
      const requestHash = createHash('sha256').update(JSON.stringify({
        authorization_id: authorizationId,
        source_owner_id: authorization.sourceUserId,
        target_owner_id: current.user.id,
        source_version: preview.source_version,
        target_version: preview.target_version,
        manifest_version: preview.manifest_version,
        manifest_hash: preview.manifest_hash,
      })).digest('hex')
      const event = await confirmClaimAuthorization(
        authDatabase, authorizationId, current.user.id, current.session.id,
        {
          sourceVersion: preview.source_version,
          targetVersion: preview.target_version,
          requestHash,
          manifestVersion: preview.manifest_version,
          manifestHash: preview.manifest_hash,
        },
      )
      res.setHeader('Cache-Control', 'no-store')
      clearClaimAuthorizationCookie(req, res, config)
      res.status(202).json({ eventId: event.id, status: event.status })
    } catch (error) {
      if (error instanceof ClaimAuthorizationError) {
        if (error.statusCode === 404 || error.statusCode === 409) {
          clearClaimAuthorizationCookie(req, res, config)
        }
        res.status(error.statusCode).json({ detail: error.message })
        return
      }
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to confirm account claim:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'claim confirmation unavailable' })
    }
  })

  app.get('/api/v1/account/claims/events/:eventId', async (req: Request, res: Response) => {
    if (!authDatabase) {
      res.status(503).json({ detail: 'claim authorization storage is unavailable' })
      return
    }
    const eventId = String(req.params.eventId ?? '')
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      const found = await authDatabase.query<{
        id: string
        payload: Record<string, string | number>
        status: string
      }>(`
        SELECT "id", "payload", "status" FROM "auth_outbox"
        WHERE "id" = $1 AND "event_type" = 'account_claim_authorized'
      `, [eventId])
      const event = found.rows[0]
      const payload = event?.payload
      // Only the source and target accounts of this event may read it. A miss
      // and a foreign event return the same 404 so ids cannot be probed.
      const parties = [String(payload?.source_owner_id ?? ''), String(payload?.target_owner_id ?? '')]
      if (!event || !parties.includes(current.user.id)) {
        res.setHeader('Cache-Control', 'no-store')
        res.status(404).json({ detail: 'claim event not found' })
        return
      }
      const principal = {
        id: current.user.id,
        kind: (current.user as { isAnonymous?: boolean }).isAnonymous ? 'anonymous' as const : 'user' as const,
      }
      let claim: Record<string, unknown> | null = null
      try {
        const target = `${config.backendUrl}/api/v1/identity/claim-events/${encodeURIComponent(eventId)}`
        const upstream = await fetch(target, {
          headers: buildRequestIdentityHeaders(config.internalSecret, principal, 'GET', target),
          signal: AbortSignal.timeout(10_000),
        })
        if (upstream.ok) {
          claim = await upstream.json() as Record<string, unknown>
        } else if (upstream.status !== 404) {
          res.setHeader('Cache-Control', 'no-store')
          res.status(503).json({ detail: 'claim event status is temporarily unavailable' })
          return
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError') {
          res.setHeader('Cache-Control', 'no-store')
          res.status(503).json({ detail: 'claim event status timed out' })
          return
        }
        throw error
      }
      res.setHeader('Cache-Control', 'no-store')
      res.status(200).json({ eventId: event.id, outboxStatus: event.status, claim })
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to read claim event:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'claim event status unavailable' })
    }
  })

  app.post('/api/v1/identity/deletion', async (req: Request, res: Response) => {
    try {
      const current = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
      if (!current?.user || !current.session) {
        res.status(401).json({ detail: 'authentication required' })
        return
      }
      if (!enforceExpectedUserId(req, res, current.user.id)) return
      const isAnonymous = Boolean((current.user as { isAnonymous?: boolean }).isAnonymous)
      if (!isAnonymous) {
        const createdAtRaw = (current.session as { createdAt?: Date | string }).createdAt
        const createdAtMs = createdAtRaw instanceof Date
          ? createdAtRaw.getTime()
          : typeof createdAtRaw === 'string'
            ? Date.parse(createdAtRaw)
            : Number.NaN
        if (!Number.isFinite(createdAtMs) || Date.now() - createdAtMs > config.deletionFreshSessionWindowMs) {
          res.setHeader('Cache-Control', 'no-store')
          res.status(403).json({
            detail: { code: 'REAUTH_REQUIRED', message: '为了账户安全，请重新登录后再注销账户' },
          })
          return
        }
      }
      const principal = {
        id: current.user.id,
        kind: isAnonymous ? 'anonymous' as const : 'user' as const,
      }
      const target = `${config.backendUrl}/api/v1/identity/deletion`
      const upstream = await fetch(target, {
        method: 'POST',
        headers: buildRequestIdentityHeaders(config.internalSecret, principal, 'POST', target),
        signal: AbortSignal.timeout(10_000),
      })
      const body = await upstream.json().catch(() => ({ detail: 'account deletion could not be started' }))
      if (upstream.status === 202) {
        clearClaimAuthorizationCookie(req, res, config)
        try {
          await auth.api.revokeSessions({ headers: fromNodeHeaders(req.headers) })
        } catch {
          console.error('[gateway] account deletion started but session revocation needs retry')
        }
      }
      res.setHeader('Cache-Control', 'no-store')
      res.status(upstream.status).json(body)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to start account deletion:', status)
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'account deletion unavailable' })
    }
  })

  // Guard email sign-up against pre-registration password takeover (C2):
  // validate payload and enforce rate limits BEFORE touching any existing
  // unverified registration; verified duplicates return an opaque response
  // without mutating credentials or emitting OTPs; browser sessions receive a
  // signed HttpOnly cookie binding the OTP verification to this signup attempt.
  app.post('/api/auth/sign-up/email', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const rawPassword = typeof req.body?.password === 'string' ? req.body.password : ''
    const normalizedEmail = rawEmail.toLowerCase()
    if (
      !rawName
      || rawName.length > 100
      || !normalizedEmail
      || normalizedEmail.length > 254
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
      || rawPassword.length < 8
      || rawPassword.length > 128
    ) {
      res.setHeader('Cache-Control', 'no-store')
      res.status(400).json({ detail: '请填写有效的昵称、邮箱与 8–128 位密码' })
      return
    }
    try {
      const clientIp = trustedClientIp(req, config)
      if (
        !(await consumeWindow(`signup-ip:${clientIp}`, 60_000, 20))
        || !(await consumeWindow(`signup-email:${normalizedEmail}`, 10 * 60_000, 6))
      ) {
        res.setHeader('Cache-Control', 'no-store')
        res.status(429).json({ detail: '请求过于频繁，请稍后再试' })
        return
      }
      if (authDatabase) {
        const outcome = await prepareFreshEmailSignUp(authDatabase, normalizedEmail)
        if (outcome === 'already_verified') {
          res.clearCookie(SIGNUP_BINDING_COOKIE, signupBindingCookieOptions(req, config))
          res.setHeader('Cache-Control', 'no-store')
          res.status(200).json({ status: true })
          return
        }
      }
      const upstream = await invokeBetterAuth(auth, config, req, JSON.stringify(req.body ?? {}))
      if (upstream.ok && authDatabase) {
        const created = await authDatabase.query<{ id: string }>(
          `SELECT "id" FROM "user" WHERE lower("email") = $1 AND "emailVerified" = false`,
          [normalizedEmail],
        )
        const userId = created.rows[0]?.id
        if (userId) {
          res.cookie(
            SIGNUP_BINDING_COOKIE,
            signSignupBinding(config.authSecret, userId, normalizedEmail),
            {
              ...signupBindingCookieOptions(req, config),
              maxAge: SIGNUP_BINDING_TTL_MS,
            },
          )
        }
      }
      await sendBetterAuthResponse(res, upstream, true)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] sign-up handler failed:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: '注册服务暂时不可用，请稍后重试' })
    }
  })

  app.post('/api/auth/email-otp/verify-email', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const normalizedEmail = rawEmail.toLowerCase()
    const rawBinding = readCookieValue(req, SIGNUP_BINDING_COOKIE, 256)
    try {
      if (authDatabase && normalizedEmail) {
        const current = await authDatabase.query<{ id: string; email_verified: boolean }>(
          `SELECT "id", "emailVerified" AS email_verified FROM "user" WHERE lower("email") = $1`,
          [normalizedEmail],
        )
        const row = current.rows[0]
        const boundUserId = rawBinding ? verifySignupBinding(config.authSecret, rawBinding, normalizedEmail) : null
        // Require a valid signup-binding cookie whenever activating an unverified
        // registration so a stale OTP cannot activate a different signup's password.
        if (!row || row.email_verified || !boundUserId || row.id !== boundUserId) {
          res.clearCookie(SIGNUP_BINDING_COOKIE, signupBindingCookieOptions(req, config))
          res.setHeader('Cache-Control', 'no-store')
          res.status(409).json({
            detail: { code: 'SIGNUP_EXPIRED', message: '注册验证会话已变更，请重新填写注册信息并获取新验证码' },
          })
          return
        }
      }
      const upstream = await invokeBetterAuth(auth, config, req, JSON.stringify(req.body ?? {}))
      if (upstream.ok) {
        res.clearCookie(SIGNUP_BINDING_COOKIE, signupBindingCookieOptions(req, config))
      }
      await sendBetterAuthResponse(res, upstream, true)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] email verification failed:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: '邮箱验证服务暂时不可用，请稍后重试' })
    }
  })

  app.post('/api/auth/email-otp/send-verification-otp', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const normalizedEmail = rawEmail.toLowerCase()
    const otpType = typeof req.body?.type === 'string' ? req.body.type : ''
    const rawBinding = readCookieValue(req, SIGNUP_BINDING_COOKIE, 256)
    try {
      if (otpType === 'email-verification' && authDatabase && normalizedEmail) {
        const current = await authDatabase.query<{ id: string; email_verified: boolean }>(
          `SELECT "id", "emailVerified" AS email_verified FROM "user" WHERE lower("email") = $1`,
          [normalizedEmail],
        )
        const row = current.rows[0]
        const boundUserId = rawBinding ? verifySignupBinding(config.authSecret, rawBinding, normalizedEmail) : null
        if (!row || row.email_verified || !boundUserId || row.id !== boundUserId) {
          res.clearCookie(SIGNUP_BINDING_COOKIE, signupBindingCookieOptions(req, config))
          res.setHeader('Cache-Control', 'no-store')
          res.status(409).json({
            detail: { code: 'SIGNUP_EXPIRED', message: '注册验证会话已变更，请重新填写注册信息并获取新验证码' },
          })
          return
        }
      }
      // Enforce per-recipient OTP cooldown BEFORE Better Auth rotates the stored OTP.
      if (normalizedEmail && !(await consumeWindow(`otp-recipient:${normalizedEmail}`, 10 * 60_000, 6))) {
        res.setHeader('Cache-Control', 'no-store')
        if (otpType === 'sign-in' || otpType === 'forget-password') {
          res.status(200).json({ success: true })
          return
        }
        res.status(429).json({ detail: '验证码发送过于频繁，请稍后再试' })
        return
      }
      const upstream = await invokeBetterAuth(auth, config, req, JSON.stringify(req.body ?? {}))
      await sendBetterAuthResponse(res, upstream, false)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] send-verification-otp failed:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: '验证码发送失败，请稍后重试' })
    }
  })

  app.post('/api/auth/email-otp/request-password-reset', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim() : ''
    const normalizedEmail = rawEmail.toLowerCase()
    try {
      if (normalizedEmail && !(await consumeWindow(`otp-recipient:${normalizedEmail}`, 10 * 60_000, 6))) {
        res.setHeader('Cache-Control', 'no-store')
        res.status(200).json({ success: true })
        return
      }
      const upstream = await invokeBetterAuth(auth, config, req, JSON.stringify(req.body ?? {}))
      await sendBetterAuthResponse(res, upstream, false)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] request-password-reset failed:', status, error instanceof Error ? error.name : 'unknown error')
      res.status(status).json({ detail: '验证码发送失败，请稍后重试' })
    }
  })

  // Better Auth handles the remaining login/registration/anonymous/password flows.
  app.all('/api/auth/*', async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' && req.path === '/api/auth/sign-in/anonymous') {
      try {
        const result = await fetchAnonymousPolicy()
        if (!result.ok) {
          res.status(503).json({ detail: 'account policy is temporarily unavailable' })
          return
        }
        if (!result.allowAnonymous) {
          res.status(403).json({ detail: 'anonymous accounts are currently disabled' })
          return
        }
      } catch {
        res.status(503).json({ detail: 'account policy is temporarily unavailable' })
        return
      }
    }
    if (SANITIZED_AUTH_RESPONSE_PATHS.has(req.path)) {
      try {
        let rawBody: string | undefined
        if (!['GET', 'HEAD'].includes(req.method)) {
          const chunks: Buffer[] = []
          for await (const chunk of req) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
          rawBody = Buffer.concat(chunks).toString('utf8')
        }
        const upstream = await invokeBetterAuth(auth, config, req, rawBody)
        await sendBetterAuthResponse(res, upstream, true)
      } catch (error) {
        const status = authSessionFailureStatus(error)
        console.error('[gateway] auth handler failed:', status, error instanceof Error ? error.name : 'unknown error')
        res.status(status).json({ detail: 'authentication unavailable' })
      }
      return
    }
    // The direct Better Auth handler needs sanitized headers on the Node request.
    req.headers['x-nb-client-ip'] = trustedClientIp(req, config)
    delete req.headers['x-forwarded-for']
    delete req.headers['x-real-ip']
    delete req.headers['cf-connecting-ip']
    next()
  }, toNodeHandler(auth))

  app.all('/api/*', async (req: Request, res: Response) => {
    if (
      OPERATOR_ONLY_PATHS.has(req.path)
      || /^\/api\/v1\/config\/check\/(?!ocr$)[^/]+$/.test(req.path)
      || /^\/api\/v1\/backups(?:\/|$)/.test(req.path)
      || /^\/api\/v1\/courses\/[^/]+\/backups$/.test(req.path)
    ) {
      res.status(403).json({ detail: 'operator access required' })
      return
    }
    let principal: Principal | null
    try {
      principal = await resolvePrincipal(config, auth, req)
    } catch {
      res.status(503).json({ detail: 'authentication unavailable' })
      return
    }
    if (!principal) {
      res.status(401).json({ detail: 'authentication required' })
      return
    }

    if (!enforceExpectedUserId(req, res, principal.id)) return

    const target = `${config.backendUrl}${req.originalUrl}`
    const headers = sanitizeRequestHeaders(req.headers)
    headers['accept-encoding'] = 'identity'
    Object.assign(headers, buildRequestIdentityHeaders(config.internalSecret, principal, req.method, target))
    const proxyAbort = new AbortController()
    const abortProxy = () => {
      if (!res.writableEnded && !proxyAbort.signal.aborted) proxyAbort.abort()
    }
    const cleanupProxyListeners = () => {
      req.off('aborted', abortProxy)
      res.off('close', handleResponseClose)
      res.off('finish', cleanupProxyListeners)
    }
    const handleResponseClose = () => {
      if (!res.writableEnded) abortProxy()
      cleanupProxyListeners()
    }
    req.once('aborted', abortProxy)
    res.once('close', handleResponseClose)
    res.once('finish', cleanupProxyListeners)
    if (req.aborted || res.destroyed) abortProxy()

    const init: RequestInit & { duplex?: 'half' } = {
      method: req.method,
      headers,
      redirect: 'manual',
      signal: proxyAbort.signal,
    }
    if (!['GET', 'HEAD'].includes(req.method)) {
      init.body = Readable.toWeb(req) as unknown as ReadableStream
      init.duplex = 'half'
    }

    try {
      const upstream = await fetch(target, init)
      res.status(upstream.status)
      for (const [name, value] of Object.entries(collectResponseHeaders(upstream.headers))) {
        res.setHeader(name, value)
      }
      if (!upstream.body) {
        res.end()
        cleanupProxyListeners()
        return
      }
      // 逐块直通：SSE 不能被缓冲，否则前端 30s 空闲超时会误判断线。
      Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0])
        .on('error', () => { if (!proxyAbort.signal.aborted && !res.destroyed) res.destroy() })
        .on('close', cleanupProxyListeners)
        .pipe(res)
    } catch (error) {
      cleanupProxyListeners()
      if (proxyAbort.signal.aborted || res.destroyed) return
      // 打日志但不回显细节给客户端，避免泄露上游地址/堆栈。
      console.error(`[gateway] proxy error for ${req.method} ${req.originalUrl}:`, (error as Error).message)
      if (!res.headersSent) {
        res.status(503).json({ detail: 'backend unavailable' })
      } else {
        res.destroy()
      }
    }
  })

  return app
}

async function resolvePrincipal(
  config: GatewayConfig,
  auth: Auth,
  req: Request,
): Promise<Principal | null> {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
  if (!session?.user) return null
  const isAnonymous = Boolean((session.user as { isAnonymous?: boolean }).isAnonymous)
  return { id: session.user.id, kind: isAnonymous ? 'anonymous' : 'user' }
}

async function main(): Promise<void> {
  let config: GatewayConfig
  let auth: Auth
  let authDatabase: AuthDatabase
  try {
    config = loadConfig()
    await checkAuthDatabase(config)
    const runtime = createAuth(config)
    auth = runtime.auth
    authDatabase = runtime.db
  } catch (error) {
    console.error(`[gateway] startup error: ${(error as Error).message}`)
    process.exit(1)
  }
  const app = createApp(config, auth, authDatabase)
  app.listen(config.port, config.host, () => {
    startRateLimitPruning(authDatabase)
    startClaimOutboxWorker(authDatabase, config)
    startAccountDeletionWorker(authDatabase, config)
    console.log(`[gateway] listening on ${config.host}:${config.port} → ${config.backendUrl}`)
  })
}

if (process.argv[1] && process.argv[1].endsWith('main.js')) {
  void main()
}
