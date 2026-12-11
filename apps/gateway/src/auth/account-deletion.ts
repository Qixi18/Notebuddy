import { createHash, createHmac } from 'node:crypto'

import type { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import type { AuthDatabase } from './claim-authorization.js'

const POLL_INTERVAL_MS = 30_000
const DEFAULT_ANONYMOUS_RETENTION_DAYS = 90
const OTP_IDENTIFIER_PREFIXES = [
  'email-verification-otp-',
  'sign-in-otp-',
  'forget-password-otp-',
  'change-email-otp-',
] as const

export function verificationIdentifiersForEmail(email: string): string[] {
  const trimmed = email.trim()
  const lower = trimmed.toLowerCase()
  const identifiers = new Set<string>([trimmed, lower])
  for (const prefix of OTP_IDENTIFIER_PREFIXES) {
    identifiers.add(`${prefix}${lower}`)
    if (trimmed !== lower) identifiers.add(`${prefix}${trimmed}`)
  }
  return [...identifiers]
}

export function startAccountDeletionWorker(
  db: AuthDatabase,
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  pollIntervalMs = POLL_INTERVAL_MS,
): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const principalIds = await completedDeletions(config)
      const completed: string[] = []
      for (const principalId of principalIds) {
        try {
          await anonymizeAuthAccount(db, principalId)
          completed.push(principalId)
        } catch (error) {
          console.error('[gateway] failed to anonymize a deleted account:', error instanceof Error ? error.name : 'unknown error')
        }
      }
      if (completed.length) {
        const acknowledged = await acknowledgeCompletedDeletions(config, completed)
        console.info('[gateway] completed account lifecycle cleanup:', acknowledged)
      }
      const claimedPrincipals = await completedClaims(config)
      const cleanedClaims: string[] = []
      for (const principalId of claimedPrincipals) {
        try {
          await anonymizeAuthAccount(db, principalId)
          cleanedClaims.push(principalId)
        } catch (error) {
          console.error('[gateway] failed to retire a claimed anonymous account:', error instanceof Error ? error.name : 'unknown error')
        }
      }
      if (cleanedClaims.length) {
        const acknowledged = await acknowledgeCompletedClaims(config, cleanedClaims)
        console.info('[gateway] completed account claim cleanup:', acknowledged)
      }
      // Note: Do not blindly sweep guests from the auth DB alone; the backend owns
      // anonymous retention policy and reports retired business-backed guests via
      // completed-deletions / completed-claims. Call sweepExpiredAuthOnlyGuests
      // only with an explicit isAuthOnly predicate confirmed against the backend.
    } catch (error) {
      console.error('[gateway] account lifecycle sync is unavailable:', error instanceof Error ? error.name : 'unknown error')
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => { void tick() }, pollIntervalMs)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}

async function completedClaims(
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
): Promise<string[]> {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', config.internalSecret)
    .update('completed-claims-v1.' + timestamp).digest('hex')
  const response = await fetch(
    config.backendUrl.replace(/\/+$/, '') + '/api/v1/internal/user-system/completed-claims',
    { headers: { 'x-nb-policy-timestamp': timestamp, 'x-nb-policy-signature': signature }, signal: AbortSignal.timeout(5_000) },
  )
  if (!response.ok) throw new Error('claim lifecycle backend returned ' + response.status)
  const payload = await response.json() as { principal_ids?: unknown }
  if (!Array.isArray(payload.principal_ids) || payload.principal_ids.some((item) => typeof item !== 'string')) {
    throw new Error('claim lifecycle response is invalid')
  }
  return payload.principal_ids as string[]
}

async function acknowledgeCompletedClaims(
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  principalIds: string[],
): Promise<number> {
  const body = JSON.stringify({ principal_ids: principalIds })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', config.internalSecret)
    .update('completed-claims-ack-v1.' + timestamp + '.' + body).digest('hex')
  const response = await fetch(
    config.backendUrl.replace(/\/+$/, '') + '/api/v1/internal/user-system/completed-claims/ack',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-nb-policy-timestamp': timestamp, 'x-nb-policy-signature': signature },
      body,
      signal: AbortSignal.timeout(5_000),
    },
  )
  if (!response.ok) throw new Error('claim lifecycle acknowledgement returned ' + response.status)
  const payload = await response.json() as { acknowledged?: unknown }
  if (typeof payload.acknowledged !== 'number') throw new Error('claim lifecycle acknowledgement response is invalid')
  return payload.acknowledged
}

async function acknowledgeCompletedDeletions(
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  principalIds: string[],
): Promise<number> {
  const body = JSON.stringify({ principal_ids: principalIds })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', config.internalSecret)
    .update('completed-deletions-ack-v1.' + timestamp + '.' + body).digest('hex')
  const response = await fetch(
    config.backendUrl.replace(/\/+$/, '') + '/api/v1/internal/user-system/completed-deletions/ack',
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-nb-policy-timestamp': timestamp,
        'x-nb-policy-signature': signature,
      },
      body,
      signal: AbortSignal.timeout(5_000),
    },
  )
  if (!response.ok) throw new Error('lifecycle acknowledgement returned ' + response.status)
  const payload = await response.json() as { acknowledged?: unknown }
  if (typeof payload.acknowledged !== 'number') throw new Error('lifecycle acknowledgement response is invalid')
  return payload.acknowledged
}

async function completedDeletions(
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
): Promise<string[]> {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', config.internalSecret)
    .update('completed-deletions-v1.' + timestamp).digest('hex')
  const response = await fetch(
    config.backendUrl.replace(/\/+$/, '') + '/api/v1/internal/user-system/completed-deletions',
    {
      headers: {
        'x-nb-policy-timestamp': timestamp,
        'x-nb-policy-signature': signature,
      },
      signal: AbortSignal.timeout(5_000),
    },
  )
  if (!response.ok) throw new Error('lifecycle backend returned ' + response.status)
  const payload = await response.json() as { principal_ids?: unknown }
  if (!Array.isArray(payload.principal_ids)
      || payload.principal_ids.some((item) => typeof item !== 'string')) {
    throw new Error('lifecycle backend response is invalid')
  }
  return payload.principal_ids as string[]
}

export async function anonymizeAuthAccount(db: AuthDatabase, principalId: string): Promise<void> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{ email: string }>(
      'SELECT "email" FROM "user" WHERE "id" = $1 FOR UPDATE',
      [principalId],
    )
    const user = result.rows[0]
    if (!user) {
      await client.query('COMMIT')
      return
    }
    const identifiers = verificationIdentifiersForEmail(user.email)
    await client.query('DELETE FROM "session" WHERE "userId" = $1', [principalId])
    await client.query('DELETE FROM "account" WHERE "userId" = $1', [principalId])
    await client.query(
      'DELETE FROM "verification" WHERE lower("identifier") = ANY($1::text[])',
      [identifiers.map((item) => item.toLowerCase())],
    )
    await client.query(
      'UPDATE "user" SET "name" = $2, "email" = $3, "emailVerified" = false, ' +
      '"image" = NULL, "isAnonymous" = true, "updatedAt" = $4 WHERE "id" = $1',
      [principalId, '已注销用户', tombstoneEmail(principalId), new Date()],
    )
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

/**
 * Retire anonymous auth-only accounts whose sessions all expired past the
 * retention cutoff and that have no pending claim authorization.
 */
export async function sweepExpiredAuthOnlyGuests(
  db: AuthDatabase,
  retentionDays = DEFAULT_ANONYMOUS_RETENTION_DAYS,
  now: Date = new Date(),
  limit = 100,
  isAuthOnly?: (principalId: string) => Promise<boolean>,
): Promise<number> {
  const safeDays = Math.max(1, Math.floor(retentionDays))
  const cutoff = new Date(now.getTime() - safeDays * 24 * 60 * 60 * 1000)
  const candidates = await db.query<{ id: string }>(
    `SELECT u."id"
     FROM "user" u
     WHERE COALESCE(u."isAnonymous", false) = true
       AND u."email" NOT LIKE 'deleted+%@deleted.notebuddy.invalid'
       AND u."updatedAt" < $1
       AND NOT EXISTS (
         SELECT 1 FROM "session" s
         WHERE s."userId" = u."id"
           AND (s."expiresAt" > $2 OR s."updatedAt" >= $1)
       )
       AND NOT EXISTS (
         SELECT 1 FROM "claim_authorizations" c
         WHERE c."source_user_id" = u."id"
           AND c."status" = 'pending'
           AND c."expires_at" > $2
       )
     ORDER BY u."updatedAt" ASC
     LIMIT $3`,
    [cutoff, now, limit],
  )
  let retired = 0
  for (const row of candidates.rows) {
    if (isAuthOnly && !(await isAuthOnly(row.id))) {
      continue
    }
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const locked = await client.query<{ id: string; email: string; updated_at: Date; is_anonymous: boolean | null }>(
        `SELECT "id", "email", "updatedAt" AS updated_at, "isAnonymous" AS is_anonymous
         FROM "user"
         WHERE "id" = $1
         FOR UPDATE`,
        [row.id],
      )
      const user = locked.rows[0]
      if (
        !user
        || user.is_anonymous !== true
        || user.email.endsWith('@deleted.notebuddy.invalid')
        || user.updated_at.getTime() >= cutoff.getTime()
      ) {
        await client.query('COMMIT')
        continue
      }
      const activeSession = await client.query<{ exists: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM "session"
           WHERE "userId" = $1 AND ("expiresAt" > $2 OR "updatedAt" >= $3)
         ) AS exists`,
        [row.id, now, cutoff],
      )
      const pendingClaim = await client.query<{ exists: boolean }>(
        `SELECT EXISTS(
           SELECT 1 FROM "claim_authorizations"
           WHERE "source_user_id" = $1 AND "status" = 'pending' AND "expires_at" > $2
         ) AS exists`,
        [row.id, now],
      )
      if (activeSession.rows[0]?.exists || pendingClaim.rows[0]?.exists) {
        await client.query('COMMIT')
        continue
      }
      const identifiers = verificationIdentifiersForEmail(user.email)
      await client.query('DELETE FROM "session" WHERE "userId" = $1', [row.id])
      await client.query('DELETE FROM "account" WHERE "userId" = $1', [row.id])
      await client.query(
        'DELETE FROM "verification" WHERE lower("identifier") = ANY($1::text[])',
        [identifiers.map((item) => item.toLowerCase())],
      )
      await client.query(
        'UPDATE "user" SET "name" = $2, "email" = $3, "emailVerified" = false, ' +
        '"image" = NULL, "isAnonymous" = true, "updatedAt" = $4 WHERE "id" = $1',
        [row.id, '已注销用户', tombstoneEmail(row.id), now],
      )
      await client.query('COMMIT')
      retired += 1
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  }
  return retired
}

function tombstoneEmail(principalId: string): string {
  const digest = createHash('sha256').update(principalId).digest('hex').slice(0, 24)
  return 'deleted+' + digest + '@deleted.notebuddy.invalid'
}
