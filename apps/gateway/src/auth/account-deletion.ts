import { createHash, createHmac } from 'node:crypto'

import Database from 'better-sqlite3'
import { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import type { AuthDatabase } from './claim-authorization.js'

const POLL_INTERVAL_MS = 30_000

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

async function anonymizeAuthAccount(db: AuthDatabase, principalId: string): Promise<void> {
  if (db instanceof Pool) {
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const result = await client.query<{ email: string }>(
        'SELECT "email" FROM "user" WHERE "id" = $1 FOR UPDATE',
        [principalId],
      )
      const user = result.rows[0]
      if (user) {
        await client.query('DELETE FROM "session" WHERE "userId" = $1', [principalId])
        await client.query('DELETE FROM "account" WHERE "userId" = $1', [principalId])
        await client.query('DELETE FROM "verification" WHERE "identifier" = $1', [user.email])
        await client.query(
          'UPDATE "user" SET "name" = $2, "email" = $3, "emailVerified" = false, ' +
          '"image" = NULL, "isAnonymous" = true, "updatedAt" = $4 WHERE "id" = $1',
          [principalId, '已注销用户', tombstoneEmail(principalId), new Date()],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
    return
  }

  const transaction = db.transaction(() => {
    const user = db.prepare('SELECT email FROM user WHERE id = ?').get(principalId) as { email: string } | undefined
    if (!user) return
    db.prepare('DELETE FROM session WHERE userId = ?').run(principalId)
    db.prepare('DELETE FROM account WHERE userId = ?').run(principalId)
    db.prepare('DELETE FROM verification WHERE identifier = ?').run(user.email)
    db.prepare(
      'UPDATE user SET name = ?, email = ?, emailVerified = 0, image = NULL, isAnonymous = 1, updatedAt = ? WHERE id = ?',
    ).run('已注销用户', tombstoneEmail(principalId), Date.now(), principalId)
  })
  transaction.immediate()
}

function tombstoneEmail(principalId: string): string {
  const digest = createHash('sha256').update(principalId).digest('hex').slice(0, 24)
  return 'deleted+' + digest + '@deleted.notebuddy.invalid'
}
