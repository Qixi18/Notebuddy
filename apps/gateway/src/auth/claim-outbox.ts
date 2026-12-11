import { createHmac } from 'node:crypto'

import type { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import { buildRequestIdentityHeaders } from '../identity/resolve.js'
import type { AuthDatabase, ClaimOutboxEvent } from './claim-authorization.js'

interface LeasedOutboxEvent extends ClaimOutboxEvent {
  attempts: number
}

interface OutboxCounts {
  delivered: number
  retryable: number
  rejected: number
}

const DELIVERY_LEASE_MS = 30_000
const REQUEST_TIMEOUT_MS = 10_000

export async function flushClaimOutbox(
  db: AuthDatabase,
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  fetcher: typeof fetch = fetch,
  now: number = Date.now(),
  batchSize = 10,
): Promise<OutboxCounts> {
  const events = await leasePostgresEvents(db, now, batchSize)
  const counts: OutboxCounts = { delivered: 0, retryable: 0, rejected: 0 }
  await Promise.all(events.map(async (event) => {
    const outcome = await deliverEvent(event, config, fetcher, now)
    if (outcome.kind === 'delivered') {
      const updated = await updateEvent(db, event.id, event.attempts, 'delivered', now, null)
      if (updated) counts.delivered += 1
    } else if (outcome.kind === 'rejected') {
      const updated = await updateEvent(db, event.id, event.attempts, 'rejected', now, outcome.errorCode)
      if (updated) counts.rejected += 1
    } else {
      const delay = Math.min(60 * 60 * 1000, 1000 * (2 ** Math.min(event.attempts, 12)))
      const updated = await updateEvent(db, event.id, event.attempts, 'pending', now + delay, outcome.errorCode)
      if (updated) counts.retryable += 1
    }
  }))
  return counts
}

export function startClaimOutboxWorker(
  db: AuthDatabase,
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  pollIntervalMs = 1_000,
): () => void {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const counts = await flushClaimOutbox(db, config)
      if (counts.delivered || counts.rejected) {
        console.info('[gateway] claim outbox batch completed:', counts)
      }
    } catch (error) {
      console.error('[gateway] claim outbox is unavailable:', error instanceof Error ? error.name : 'unknown error')
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => { void tick() }, pollIntervalMs)
  timer.unref()
  void tick()
  return () => clearInterval(timer)
}

async function leasePostgresEvents(pool: Pool, now: number, batchSize: number): Promise<LeasedOutboxEvent[]> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query<{
      id: string
      authorization_id: string
      payload: Record<string, string | number>
      attempts: number
    }>(`
      WITH ready AS (
        SELECT "id" FROM "auth_outbox"
        WHERE ("status" = 'pending' AND "available_at" <= $1)
           OR ("status" = 'delivering' AND "lease_until" <= $1)
        ORDER BY "created_at", "id"
        LIMIT $2
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "auth_outbox" AS event
      SET "status" = 'delivering', "attempts" = event."attempts" + 1,
          "lease_until" = $3, "updated_at" = $1
      FROM ready
      WHERE event."id" = ready."id"
      RETURNING event."id", event."authorization_id", event."payload", event."attempts"
    `, [new Date(now), batchSize, new Date(now + DELIVERY_LEASE_MS)])
    await client.query('COMMIT')
    return result.rows.map((row) => ({
      id: row.id,
      authorizationId: row.authorization_id,
      payload: row.payload,
      status: 'delivering',
      attempts: row.attempts,
    }))
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

async function deliverEvent(
  event: LeasedOutboxEvent,
  config: Pick<GatewayConfig, 'backendUrl' | 'internalSecret'>,
  fetcher: typeof fetch,
  now: number,
): Promise<{ kind: 'delivered' } | { kind: 'retry'; errorCode: string } | { kind: 'rejected'; errorCode: string }> {
  const body = JSON.stringify(event.payload)
  const timestamp = String(Math.floor(now / 1000))
  const signature = createHmac('sha256', config.internalSecret)
    .update(`account-claim-v1.${timestamp}.${body}`)
    .digest('hex')
  try {
    const target = `${config.backendUrl.replace(/\/+$/, '')}/api/v1/internal/account-claims/events`
    const identityHeaders = buildRequestIdentityHeaders(
      config.internalSecret,
      { id: String(event.payload.target_owner_id), kind: 'user' },
      'POST',
      target,
      now,
    )
    const response = await fetcher(
      target,
      {
        method: 'POST',
        headers: {
          ...identityHeaders,
          'content-type': 'application/json',
          'x-nb-claim-timestamp': timestamp,
          'x-nb-claim-signature': signature,
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    )
    if (response.status >= 200 && response.status < 300) return { kind: 'delivered' }
    if (response.status >= 500) return { kind: 'retry', errorCode: 'backend_unavailable' }
    if (response.status === 401) return { kind: 'retry', errorCode: 'backend_identity_unavailable' }
    return { kind: 'rejected', errorCode: `backend_rejected_${response.status}` }
  } catch {
    return { kind: 'retry', errorCode: 'backend_unavailable' }
  }
}

async function updateEvent(
  db: AuthDatabase,
  eventId: string,
  expectedAttempts: number,
  status: 'pending' | 'delivered' | 'rejected',
  availableAt: number,
  errorCode: string | null,
): Promise<boolean> {
  const result = await db.query(`
      UPDATE "auth_outbox"
      SET "status" = $1, "last_error_code" = $2, "available_at" = $3::timestamptz,
          "lease_until" = NULL, "delivered_at" = CASE WHEN $1 = 'delivered' THEN $3::timestamptz ELSE NULL END,
          "updated_at" = $3::timestamptz
      WHERE "id" = $4 AND "status" = 'delivering' AND "attempts" = $5
  `, [status, errorCode, new Date(availableAt), eventId, expectedAttempts])
  return (result.rowCount ?? 0) > 0
}
