import { config as loadDotEnv } from 'dotenv'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
  /** Required PostgreSQL authentication database; kept separate from business data. */
  authDatabaseUrl: string
  /** Better Auth 自身 baseURL，用于回调与 Origin 校验。 */
  authBaseUrl: string
  /** 是否允许缺少 Origin 的写请求（默认拒绝，用于补 CSRF 缺口）。 */
  allowMissingOrigin: boolean
  deploymentMode: 'local' | 'shared'
  emailRequired: boolean
  mailProvider: 'aliyun-directmail'
  mailFrom: string | null
  mailFromAlias: string
  mailAccessKeyId: string | null
  mailAccessKeySecret: string | null
  mailRegionId: string
  mailEndpoint: string
  /** 是否信任反向代理传入的客户端 IP 头；仅共享部署且位于可信反代后才应开启。 */
  trustProxy: boolean
  /** 注册账户注销前允许的最长会话存活时间（毫秒），超时需重新登录。 */
  deletionFreshSessionWindowMs: number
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
  if (env === process.env) {
    loadDotEnv({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') })
  }
  const internalSecret = (env.GATEWAY_INTERNAL_SECRET ?? '').trim()
  if (internalSecret.length < 16) {
    throw new Error(
      'GATEWAY_INTERNAL_SECRET is required (>=16 chars); refusing to start without an internal credential',
    )
  }
  const rawBackendUrl = (env.NOTEBOOK_BACKEND_URL ?? 'http://127.0.0.1:18000').trim()
  let backend: URL
  try {
    backend = new URL(rawBackendUrl)
  } catch {
    throw new Error('NOTEBOOK_BACKEND_URL must be an absolute HTTP(S) service URL')
  }
  if (!['http:', 'https:'].includes(backend.protocol) || backend.username || backend.password || /[?#]/.test(rawBackendUrl)) {
    throw new Error('NOTEBOOK_BACKEND_URL must use HTTP(S) without credentials, query, or fragment')
  }
  const backendUrl = backend.href.replace(/\/+$/, '')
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
  const rawEmailRequired = (env.EMAIL_REQUIRED ?? 'true').trim().toLowerCase()
  if (!['true', 'false'].includes(rawEmailRequired)) throw new Error('EMAIL_REQUIRED must be true or false')
  const emailRequired = rawEmailRequired === 'true'
  if (deploymentMode === 'shared' && !emailRequired) throw new Error('EMAIL_REQUIRED must be true in shared mode')
  const mailProvider = (env.EMAIL_PROVIDER ?? 'aliyun-directmail').trim().toLowerCase()
  if (mailProvider !== 'aliyun-directmail') throw new Error('EMAIL_PROVIDER must be aliyun-directmail')
  const mailFrom = (env.AUTH_EMAIL_FROM ?? '').trim() || null
  const mailFromAlias = (env.AUTH_EMAIL_FROM_ALIAS ?? 'NoteBuddy').trim()
  const mailAccessKeyId = (env.ALIBABA_CLOUD_ACCESS_KEY_ID ?? '').trim() || null
  const mailAccessKeySecret = (env.ALIBABA_CLOUD_ACCESS_KEY_SECRET ?? '').trim() || null
  if (emailRequired && (!mailFrom || !mailAccessKeyId || !mailAccessKeySecret)) {
    throw new Error('AUTH_EMAIL_FROM, ALIBABA_CLOUD_ACCESS_KEY_ID, and ALIBABA_CLOUD_ACCESS_KEY_SECRET are required when EMAIL_REQUIRED=true')
  }
  if (deploymentMode === 'shared' && (!mailFrom || !mailAccessKeyId || !mailAccessKeySecret)) {
    throw new Error('Aliyun DirectMail credentials and AUTH_EMAIL_FROM are required in shared mode')
  }
  const authDatabaseUrl = (env.GATEWAY_AUTH_DATABASE_URL ?? '').trim()
  if (!authDatabaseUrl.match(/^postgres(?:ql)?:\/\//)) {
    throw new Error('GATEWAY_AUTH_DATABASE_URL is required and must point to PostgreSQL')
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
  const trustProxy = (env.GATEWAY_TRUST_PROXY ?? 'false').trim().toLowerCase() === 'true'
  const deletionFreshSessionSeconds = positiveInt(
    env.GATEWAY_DELETION_FRESH_SESSION_SECONDS,
    15 * 60,
    'GATEWAY_DELETION_FRESH_SESSION_SECONDS',
  )
  return {
    host: (env.GATEWAY_HOST ?? (deploymentMode === 'shared' ? '0.0.0.0' : '127.0.0.1')).trim(),
    port,
    backendUrl,
    internalSecret,
    allowedOrigins: allowedOrigins.concat('notebuddy://auth'),
    authSecret,
    authDatabaseUrl,
    authBaseUrl,
    allowMissingOrigin,
    deploymentMode,
    emailRequired,
    mailProvider: 'aliyun-directmail',
    mailFrom,
    mailFromAlias,
    mailAccessKeyId,
    mailAccessKeySecret,
    mailRegionId: (env.ALIYUN_DIRECTMAIL_REGION_ID ?? 'cn-hangzhou').trim(),
    mailEndpoint: (env.ALIYUN_DIRECTMAIL_ENDPOINT ?? 'dm.aliyuncs.com').trim(),
    trustProxy,
    deletionFreshSessionWindowMs: deletionFreshSessionSeconds * 1000,
  }
}
