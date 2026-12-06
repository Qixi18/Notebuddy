/**
 * 向后端转发时的头部策略（ADR-0020 决定 2、3、8）。
 *
 * - 丢弃逐跳头（Connection/Transfer-Encoding 等）。
 * - 丢弃客户端自带的 `Authorization`/`Cookie`：身份只由 Gateway 判定。
 * - 丢弃客户端伪造的 `X-NB-*`：主体头必须由 Gateway 在服务端注入。
 */

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
])

const CLIENT_IDENTITY_PREFIX = 'x-nb-'
const ALLOWED_CLIENT_HEADERS = new Set([
  'accept',
  'content-type',
  'range',
  'if-match',
  'if-none-match',
  'if-modified-since',
  'if-unmodified-since',
  'if-range',
  'idempotency-key',
  'x-upload-batch-id',
])

export type IncomingHeaders = Record<string, string | string[] | undefined>

export function sanitizeRequestHeaders(incoming: IncomingHeaders): Record<string, string> {
  const forwarded: Record<string, string> = {}
  for (const [rawName, rawValue] of Object.entries(incoming)) {
    const name = rawName.toLowerCase()
    if (HOP_BY_HOP.has(name)) continue
    if (name === 'authorization' || name === 'cookie') continue
    if (name === 'x-expected-user-id') continue
    if (name.startsWith(CLIENT_IDENTITY_PREFIX)) continue
    if (!ALLOWED_CLIENT_HEADERS.has(name)) continue
    if (rawValue === undefined) continue
    forwarded[name] = Array.isArray(rawValue) ? rawValue.join(', ') : rawValue
  }
  return forwarded
}

export function shouldForwardResponseHeader(name: string): boolean {
  const lower = name.toLowerCase()
  if (HOP_BY_HOP.has(lower)) return false
  // 响应压缩由 Gateway 统一处理（接受 identity），不透传上游编码头。
  if (lower === 'content-encoding') return false
  if (lower === 'content-length') return false
  return true
}

export function collectResponseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    if (shouldForwardResponseHeader(name)) out[name] = value
  })
  return out
}
