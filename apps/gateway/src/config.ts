/**
 * Gateway 配置（ADR-0020）。
 *
 * 失败关闭：缺少内部凭据时**拒绝启动**，而不是以无认证模式对外提供服务。
 */

export interface GatewayConfig {
  port: number
  backendUrl: string
  internalSecret: string
  allowedOrigins: string[]
  /** 仅开发用：在认证接入前把请求视为单一本地主体。默认关闭。 */
  singleUserMode: boolean
  /** Better Auth 密钥；必填，避免以弱/缺省密钥启动。 */
  authSecret: string
  /** 认证库路径（开发 SQLite；生产由 PG 迁移线接管）。 */
  authDbPath: string
  /** Better Auth 自身 baseURL，用于回调与 Origin 校验。 */
  authBaseUrl: string
  /** 是否允许缺少 Origin 的写请求（默认拒绝，用于补 CSRF 缺口）。 */
  allowMissingOrigin: boolean
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (!raw) return fallback
  const value = Number.parseInt(raw, 10)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`)
  }
  return value
}

function csv(raw: string | undefined, fallback: string): string[] {
  return (raw ?? fallback)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const internalSecret = (env.GATEWAY_INTERNAL_SECRET ?? '').trim()
  if (internalSecret.length < 16) {
    throw new Error(
      'GATEWAY_INTERNAL_SECRET is required (>=16 chars); refusing to start without an internal credential',
    )
  }
  const backendUrl = (env.NOTEBOOK_BACKEND_URL ?? 'http://127.0.0.1:8000').replace(/\/+$/, '')
  const port = positiveInt(env.GATEWAY_PORT, 8080, 'GATEWAY_PORT')
  const authSecret = (env.GATEWAY_AUTH_SECRET ?? '').trim()
  if (authSecret.length < 32) {
    throw new Error('GATEWAY_AUTH_SECRET is required (>=32 chars) for session signing')
  }
  return {
    port,
    backendUrl,
    internalSecret,
    allowedOrigins: csv(
      env.GATEWAY_ALLOWED_ORIGINS,
      'http://localhost:5173,http://127.0.0.1:5173,app://notebuddy',
    ),
    singleUserMode: (env.GATEWAY_SINGLE_USER ?? 'false').trim().toLowerCase() === 'true',
    authSecret,
    authDbPath: (env.GATEWAY_AUTH_DB ?? '.runtime/gateway-auth.sqlite3').trim(),
    authBaseUrl: (env.GATEWAY_AUTH_BASE_URL ?? `http://127.0.0.1:${port}`).replace(/\/+$/, ''),
    allowMissingOrigin: (env.GATEWAY_ALLOW_MISSING_ORIGIN ?? 'false').trim().toLowerCase() === 'true',
  }
}
