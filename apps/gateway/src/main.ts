/**
 * NoteBuddy Gateway（ADR-0020）。
 *
 * 唯一公网入口：Better Auth 判定主体 → 注入内部凭据 → 流式转发到 FastAPI。
 * 认证不可用返回 503，未认证返回 401，不降级为游客。
 */

import express, { type NextFunction, type Request, type Response } from 'express'
import { Readable } from 'node:stream'

import { fromNodeHeaders, toNodeHandler } from 'better-auth/node'

import { createAuth, type Auth } from './auth/server.js'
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

export function createApp(config: GatewayConfig, auth: Auth): express.Express {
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
        'Content-Type, Idempotency-Key, X-Upload-Batch-ID, Range, X-Expected-User-Id',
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

  // Better Auth 自带 HTTP 处理：登录/注册/匿名/登出/会话。
  app.all('/api/auth/*', toNodeHandler(auth))

  app.all('/api/*', async (req: Request, res: Response) => {
    if (OPERATOR_ONLY_PATHS.has(req.path) || /^\/api\/v1\/config\/check\/(?!ocr$)[^/]+$/.test(req.path)) {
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
      res.status(409).json({ detail: 'account changed; reload before retrying' })
      return
    }

    const target = `${config.backendUrl}${req.originalUrl}`
    const headers = sanitizeRequestHeaders(req.headers)
    headers['accept-encoding'] = 'identity'
    Object.assign(headers, buildIdentityHeaders(config.internalSecret, principal))

    const init: RequestInit & { duplex?: 'half' } = {
      method: req.method,
      headers,
      redirect: 'manual',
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
        return
      }
      // 逐块直通：SSE 不能被缓冲，否则前端 30s 空闲超时会误判断线。
      Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0])
        .on('error', () => res.destroy())
        .pipe(res)
    } catch (error) {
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
  try {
    config = loadConfig()
    await checkAuthDatabase(config)
    auth = createAuth(config).auth
  } catch (error) {
    console.error(`[gateway] startup error: ${(error as Error).message}`)
    process.exit(1)
  }
  const app = createApp(config, auth)
  app.listen(config.port, config.host, () => {
    console.log(`[gateway] listening on ${config.host}:${config.port} → ${config.backendUrl}`)
  })
}

if (process.argv[1] && process.argv[1].endsWith('main.js')) {
  void main()
}
