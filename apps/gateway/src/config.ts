/**
 * Gateway 配置（ADR-0020）。
 *
 * 失败关闭：缺少内部凭据时**拒绝启动**，而不是以无认证模式对外提供服务。
 */

export interface GatewayConfig {
  host: string
  port: number
  backendUrl: string
  internalSecret: string
  allowedOrigins: string[]
  /** Better Auth 密钥；必填，避免以弱/缺省密钥启动。 */
  authSecret: string
  /** 认证库路径（开发 SQLite；生产由 PG 迁移线接管）。 */
  authDbPath: string
  authDatabaseUrl: string | null
  /** Better Auth 自身 baseURL，用于回调与 Origin 校验。 */
  authBaseUrl: string
  /** 是否允许缺少 Origin 的写请求（默认拒绝，用于补 CSRF 缺口）。 */
  allowMissingOrigin: boolean
  deploymentMode: 'local' | 'shared'
  mailFrom: string | null
  mailApiKey: string | null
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

function isSecureTrustedOrigin(origin: string): boolean {
  try {
    const protocol = new URL(origin).protocol
    return protocol === 'https:' || protocol === 'app:' || protocol === 'notebuddy:'
  } catch {
    return false
  }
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
  const deploymentMode = (env.GATEWAY_DEPLOYMENT_MODE ?? 'local').trim().toLowerCase()
  if (deploymentMode !== 'local' && deploymentMode !== 'shared') {
    throw new Error('GATEWAY_DEPLOYMENT_MODE must be local or shared')
  }
  if ((env.GATEWAY_SINGLE_USER ?? 'false').trim().toLowerCase() === 'true') {
    throw new Error('GATEWAY_SINGLE_USER is no longer supported; requests must use Better Auth sessions')
  }
  const mailFrom = (env.GATEWAY_MAIL_FROM ?? '').trim() || null
  const mailApiKey = (env.GATEWAY_MAIL_API_KEY ?? '').trim() || null
  if (deploymentMode === 'shared' && (!mailFrom || !mailApiKey)) {
    throw new Error('GATEWAY_MAIL_FROM and GATEWAY_MAIL_API_KEY are required in shared mode')
  }
  const authDatabaseUrl = (env.GATEWAY_AUTH_DATABASE_URL ?? '').trim() || null
  if (deploymentMode === 'shared' && !authDatabaseUrl?.match(/^postgres(?:ql)?:\/\//)) {
    throw new Error('GATEWAY_AUTH_DATABASE_URL must point to PostgreSQL in shared mode')
  }
  const allowMissingOrigin = (env.GATEWAY_ALLOW_MISSING_ORIGIN ?? 'false').trim().toLowerCase() === 'true'
  if (deploymentMode === 'shared' && allowMissingOrigin) {
    throw new Error('GATEWAY_ALLOW_MISSING_ORIGIN must be false in shared mode')
  }
  const configuredOrigins = (env.GATEWAY_ALLOWED_ORIGINS ?? '').trim()
  if (deploymentMode === 'shared' && !configuredOrigins) {
    throw new Error('GATEWAY_ALLOWED_ORIGINS must be explicitly configured in shared mode')
  }
  const allowedOrigins = csv(
    configuredOrigins || undefined,
    'http://localhost:5173,http://127.0.0.1:5173,app://notebuddy',
  )
  if (deploymentMode === 'shared' && allowedOrigins.length === 0) {
    throw new Error('GATEWAY_ALLOWED_ORIGINS must contain at least one trusted origin in shared mode')
  }
  if (deploymentMode === 'shared' && allowedOrigins.some((origin) => !isSecureTrustedOrigin(origin))) {
    throw new Error('GATEWAY_ALLOWED_ORIGINS must use HTTPS or approved desktop protocols in shared mode')
  }
  const authBaseUrl = (env.GATEWAY_AUTH_BASE_URL ?? '').trim().replace(/\/+$/, '') || `http://127.0.0.1:${port}`
  if (deploymentMode === 'shared' && new URL(authBaseUrl).protocol !== 'https:') {
    throw new Error('GATEWAY_AUTH_BASE_URL must use HTTPS in shared mode')
  }
  return {
    host: (env.GATEWAY_HOST ?? (deploymentMode === 'shared' ? '0.0.0.0' : '127.0.0.1')).trim(),
    port,
    backendUrl,
    internalSecret,
    allowedOrigins: allowedOrigins.concat('notebuddy://auth'),
    authSecret,
    authDbPath: (env.GATEWAY_AUTH_DB ?? '.runtime/gateway-auth.sqlite3').trim(),
    authDatabaseUrl,
    authBaseUrl,
    allowMissingOrigin,
    deploymentMode,
    mailFrom,
    mailApiKey,
  }
}
