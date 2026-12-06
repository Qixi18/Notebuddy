/**
 * NoteBuddy Gateway（ADR-0020）。
 *
 * 唯一公网入口：Better Auth 判定主体 → 注入内部凭据 → 流式转发到 FastAPI。
 * 认证不可用返回 503，未认证返回 401，不降级为游客。
 */

import express, { type NextFunction, type Request, type Response } from 'express'
import { createHmac } from 'node:crypto'
import { Readable } from 'node:stream'

import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'

import { createAuth, type Auth } from './auth/server.js'
import {
  ClaimAuthorizationError,
  createClaimAuthorization,
  getClaimPreviewAuthorization,
  type AuthDatabase,
} from './auth/claim-authorization.js'
import { startClaimOutboxWorker } from './auth/claim-outbox.js'
import { checkAuthDatabase } from './auth/migrate.js'
import { loadConfig, type GatewayConfig } from './config.js'
import { buildIdentityHeaders, type Principal } from './identity/resolve.js'
import { collectResponseHeaders, sanitizeRequestHeaders } from './proxy/backend.js'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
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
      res.setHeader('Cache-Control', 'no-store')
      res.status(201).json({
        authorizationId: authorization.id,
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
    const authorizationId = req.body?.authorizationId
    if (typeof authorizationId !== 'string' || !authorizationId.trim() || authorizationId.length > 128) {
      res.status(422).json({ detail: 'authorization ID is required' })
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

  // Better Auth handles the remaining login/registration/anonymous/password flows.
  app.all('/api/auth/*', toNodeHandler(auth))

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
    console.log(`[gateway] listening on ${config.host}:${config.port} → ${config.backendUrl}`)
  })
}

if (process.argv[1] && process.argv[1].endsWith('main.js')) {
  void main()
}
