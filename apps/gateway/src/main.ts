/**
 * NoteBuddy Gateway（ADR-0020）。
 *
 * 唯一公网入口：Better Auth 判定主体 → 注入内部凭据 → 流式转发到 FastAPI。
 * 认证不可用返回 503，未认证返回 401，不降级为游客。
 */

import express, { type NextFunction, type Request, type Response } from 'express'
import { createHash, createHmac } from 'node:crypto'
import { Readable } from 'node:stream'

import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'

import { createAuth, type Auth } from './auth/server.js'
import {
  ClaimAuthorizationError,
  confirmClaimAuthorization,
  createClaimAuthorization,
  getClaimPreviewAuthorization,
  getConfirmedClaimEvent,
  type AuthDatabase,
} from './auth/claim-authorization.js'
import { startClaimOutboxWorker } from './auth/claim-outbox.js'
import { startAccountDeletionWorker } from './auth/account-deletion.js'
import { checkAuthDatabase } from './auth/migrate.js'
import { loadConfig, type GatewayConfig } from './config.js'
import { buildIdentityHeaders, type Principal } from './identity/resolve.js'
import { collectResponseHeaders, sanitizeRequestHeaders } from './proxy/backend.js'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const CLAIM_AUTH_COOKIE = 'nb_claim_authorization'
const CLAIM_AUTH_COOKIE_PATH = '/api/v1/account/claims'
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

function readClaimAuthorizationCookie(req: Request): string | null {
  const cookieHeader = req.headers.cookie
  if (!cookieHeader) return null
  for (const cookie of cookieHeader.split(';')) {
    const separator = cookie.indexOf('=')
    if (separator < 0 || cookie.slice(0, separator).trim() !== CLAIM_AUTH_COOKIE) continue
    try {
      const value = decodeURIComponent(cookie.slice(separator + 1).trim())
      return value && value.length <= 128 ? value : null
    } catch {
      return null
    }
  }
  return null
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
    try {
      const sessions = await auth.api.listSessions({ headers: fromNodeHeaders(req.headers) })
      res.setHeader('Cache-Control', 'no-store')
      res.json(sessions.map(({ id, createdAt, expiresAt }) => ({ id, createdAt, expiresAt })))
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to list account sessions:', status)
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'authentication unavailable' })
    }
  })
  app.post('/api/auth/revoke-session', express.json({ limit: '16kb' }), async (req: Request, res: Response) => {
    const sessionId = req.body?.sessionId
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 128) {
      res.status(400).json({ detail: 'session ID is required' })
      return
    }
    try {
      const headers = fromNodeHeaders(req.headers)
      const sessions = await auth.api.listSessions({ headers })
      const target = sessions.find((session) => session.id === sessionId)
      if (!target) {
        res.setHeader('Cache-Control', 'no-store')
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
      res.setHeader('Cache-Control', 'no-store')
      res.json(result.response)
    } catch (error) {
      const status = authSessionFailureStatus(error)
      console.error('[gateway] failed to revoke account session:', status)
      res.status(status).json({ detail: status === 401 ? 'session unavailable' : 'authentication unavailable' })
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
      const upstream = await fetch(`${config.backendUrl}/api/v1/internal/account-claims/preview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...buildIdentityHeaders(config.internalSecret, { id: current.user.id, kind: 'user' }),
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
        res.status(error.statusCode).json({ detail: error.message })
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
      const upstream = await fetch(`${config.backendUrl}/api/v1/internal/account-claims/preview`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...buildIdentityHeaders(config.internalSecret, { id: current.user.id, kind: 'user' }),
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
        const upstream = await fetch(
          `${config.backendUrl}/api/v1/identity/claim-events/${encodeURIComponent(eventId)}`,
          { headers: { ...buildIdentityHeaders(config.internalSecret, principal) }, signal: AbortSignal.timeout(10_000) },
        )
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
      const principal = {
        id: current.user.id,
        kind: (current.user as { isAnonymous?: boolean }).isAnonymous ? 'anonymous' as const : 'user' as const,
      }
      const upstream = await fetch(`${config.backendUrl}/api/v1/identity/deletion`, {
        method: 'POST',
        headers: { ...buildIdentityHeaders(config.internalSecret, principal) },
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

  // Better Auth handles the remaining login/registration/anonymous/password flows.
  app.all('/api/auth/*', async (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'POST' && req.path === '/api/auth/sign-in/anonymous') {
      try {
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
        if (!policy.ok) {
          res.status(503).json({ detail: 'account policy is temporarily unavailable' })
          return
        }
        const value = await policy.json() as { allow_anonymous?: unknown }
        if (value.allow_anonymous !== true) {
          res.status(403).json({ detail: 'anonymous accounts are currently disabled' })
          return
        }
      } catch {
        res.status(503).json({ detail: 'account policy is temporarily unavailable' })
        return
      }
    }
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

    const expectedUserId = req.headers['x-expected-user-id']
    if (typeof expectedUserId === 'string' && expectedUserId !== principal.id) {
      res.status(409).json({
        detail: { code: 'ACCOUNT_CHANGED', message: 'account changed; reload before retrying' },
      })
      return
    }

    const target = `${config.backendUrl}${req.originalUrl}`
    const headers = sanitizeRequestHeaders(req.headers)
    headers['accept-encoding'] = 'identity'
    Object.assign(headers, buildIdentityHeaders(config.internalSecret, principal))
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
    startClaimOutboxWorker(authDatabase, config)
    startAccountDeletionWorker(authDatabase, config)
    console.log(`[gateway] listening on ${config.host}:${config.port} → ${config.backendUrl}`)
  })
}

if (process.argv[1] && process.argv[1].endsWith('main.js')) {
  void main()
}
