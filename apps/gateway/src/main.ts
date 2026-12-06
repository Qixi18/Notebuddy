/**
 * NoteBuddy Gateway（ADR-0020）。
 *
 * 唯一公网入口：判定主体 → 注入内部凭据 → 流式转发到 FastAPI。
 * 认证接入（Better Auth）之前，未开启 `GATEWAY_SINGLE_USER` 时一律 401（默认拒绝），
 * 认证/后端不可用返回 503，不降级为游客。
 */

import express, { type Request, type Response } from 'express'
import { Readable } from 'node:stream'

import { loadConfig, type GatewayConfig } from './config.js'
import { buildIdentityHeaders, type Principal } from './identity/resolve.js'
import {
  collectResponseHeaders,
  sanitizeRequestHeaders,
} from './proxy/backend.js'

export function createApp(config: GatewayConfig): express.Express {
  const app = express()
  app.disable('x-powered-by')

  app.use((req: Request, res: Response, next) => {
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
        'Content-Type, Idempotency-Key, X-Upload-Batch-ID, X-Notebook-Settings-Token',
      )
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
      if (req.method === 'OPTIONS') {
        res.status(204).end()
        return
      }
    }
    next()
  })

  app.get('/healthz', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'notebuddy-gateway' })
  })

  app.use(async (req: Request, res: Response) => {
    const principal = resolvePrincipal(config, req)
    if (!principal) {
      // 默认拒绝：未认证请求不转发、不降级为游客。
      res.status(401).json({ detail: 'authentication required' })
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
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
    if (hasBody) {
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
    } catch {
      if (!res.headersSent) {
        res.status(503).json({ detail: 'backend unavailable' })
      } else {
        res.destroy()
      }
    }
  })

  return app
}

function resolvePrincipal(config: GatewayConfig, _req: Request): Principal | null {
  if (config.singleUserMode) {
    return { id: 'local-single-user', kind: 'user' }
  }
  // Better Auth 尚未接入：默认拒绝。
  return null
}

function main(): void {
  let config: GatewayConfig
  try {
    config = loadConfig()
  } catch (error) {
    console.error(`[gateway] configuration error: ${(error as Error).message}`)
    process.exit(1)
  }
  const app = createApp(config)
  app.listen(config.port, '127.0.0.1', () => {
    console.log(`[gateway] listening on 127.0.0.1:${config.port} → ${config.backendUrl}`)
  })
}

if (process.argv[1] && process.argv[1].endsWith('main.js')) {
  main()
}
