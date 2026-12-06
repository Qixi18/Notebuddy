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
  return {
    port: positiveInt(env.GATEWAY_PORT, 8080, 'GATEWAY_PORT'),
    backendUrl,
    internalSecret,
    allowedOrigins: csv(
      env.GATEWAY_ALLOWED_ORIGINS,
      'http://localhost:5173,http://127.0.0.1:5173,app://notebuddy',
    ),
    singleUserMode: (env.GATEWAY_SINGLE_USER ?? 'false').trim().toLowerCase() === 'true',
  }
}
