/**
 * 可信主体与内部凭据（ADR-0020）。
 *
 * Gateway 是唯一能签发主体的组件；Backend 只验证签名，不接受客户端自带的身份头。
 * 签名覆盖 `principal.kind.timestamp`，时间窗默认 60 秒，用于限制重放。
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

export type PrincipalKind = 'user' | 'anonymous'

export interface Principal {
  id: string
  kind: PrincipalKind
}

export const PRINCIPAL_HEADER = 'x-nb-internal-principal'
export const KIND_HEADER = 'x-nb-internal-kind'
export const TIMESTAMP_HEADER = 'x-nb-internal-timestamp'
export const SIGNATURE_HEADER = 'x-nb-internal-signature'
export const REQUEST_SIGNATURE_HEADER = 'x-nb-internal-request-signature'

export const INTERNAL_HEADERS = [
  PRINCIPAL_HEADER,
  KIND_HEADER,
  TIMESTAMP_HEADER,
  SIGNATURE_HEADER,
  REQUEST_SIGNATURE_HEADER,
] as const

export function signPrincipal(secret: string, principal: Principal, timestamp: string): string {
  return createHmac('sha256', secret)
    .update(`${principal.id}.${principal.kind}.${timestamp}`)
    .digest('hex')
}

export function signInternalRequest(
  secret: string,
  principal: Principal,
  timestamp: string,
  method: string,
  path: string,
): string {
  return createHmac('sha256', secret)
    .update(`internal-req-v2.${method.toUpperCase()}.${path}.${principal.id}.${principal.kind}.${timestamp}`)
    .digest('hex')
}

export function buildIdentityHeaders(
  secret: string,
  principal: Principal,
  now: number = Date.now(),
  request?: { method: string; path: string },
): Record<string, string> {
  const timestamp = String(Math.floor(now / 1000))
  const headers: Record<string, string> = {
    [PRINCIPAL_HEADER]: principal.id,
    [KIND_HEADER]: principal.kind,
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: signPrincipal(secret, principal, timestamp),
  }
  if (request) {
    headers[REQUEST_SIGNATURE_HEADER] = signInternalRequest(
      secret,
      principal,
      timestamp,
      request.method,
      request.path,
    )
  }
  return headers
}

/** 与 Backend 侧实现对齐的校验，便于本仓库自测。 */
export function verifyIdentity(
  secret: string,
  headers: Record<string, string | string[] | undefined>,
  options: { maxSkewSeconds?: number; now?: number } = {},
): Principal | null {
  const maxSkewSeconds = options.maxSkewSeconds ?? 60
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000)
  const read = (name: string): string | undefined => {
    const value = headers[name]
    return Array.isArray(value) ? value[0] : value
  }
  const id = read(PRINCIPAL_HEADER)
  const kind = read(KIND_HEADER)
  const timestamp = read(TIMESTAMP_HEADER)
  const signature = read(SIGNATURE_HEADER)
  if (!id || !kind || !timestamp || !signature) return null
  if (kind !== 'user' && kind !== 'anonymous') return null
  if (!/^\d+$/.test(timestamp)) return null
  if (Math.abs(nowSeconds - Number(timestamp)) > maxSkewSeconds) return null
  const expected = signPrincipal(secret, { id, kind }, timestamp)
  const given = Buffer.from(signature, 'utf8')
  const want = Buffer.from(expected, 'utf8')
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null
  return { id, kind }
}
