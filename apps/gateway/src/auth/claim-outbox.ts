import { createHmac } from 'node:crypto'

import Database from 'better-sqlite3'
import { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import { buildIdentityHeaders } from '../identity/resolve.js'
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
  const events = db instanceof Pool
    ? await leasePostgresEvents(db, now, batchSize)
    : leaseSqliteEvents(db, now, batchSize)
  const counts: OutboxCounts = { delivered: 0, retryable: 0, rejected: 0 }
  await Promise.all(events.map(async (event) => {
    const outcome = await deliverEvent(event, config, fetcher, now)
    if (outcome.kind === 'delivered') {
      await updateEvent(db, event.id, 'delivered', now, null)
      counts.delivered += 1
    } else if (outcome.kind === 'rejected') {
      await updateEvent(db, event.id, 'rejected', now, outcome.errorCode)
      counts.rejected += 1
    } else {
      const delay = Math.min(60 * 60 * 1000, 1000 * (2 ** Math.min(event.attempts, 12)))
      await updateEvent(db, event.id, 'pending', now + delay, outcome.errorCode)
      counts.retryable += 1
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

function leaseSqliteEvents(db: Database.Database, now: number, batchSize: number): LeasedOutboxEvent[] {
  const transaction = db.transaction(() => {
    const rows = db.prepare(`
      SELECT id, authorization_id, payload, status, attempts
      FROM auth_outbox
      WHERE (status = 'pending' AND available_at <= ?)
         OR (status = 'delivering' AND lease_until <= ?)
      ORDER BY created_at, id
      LIMIT ?
    `).all(now, now, batchSize) as Array<{
      id: string
      authorization_id: string
      payload: string
      status: ClaimOutboxEvent['status']
      attempts: number
    }>
    const update = db.prepare(`
      UPDATE auth_outbox
      SET status = 'delivering', attempts = attempts + 1, lease_until = ?, updated_at = ?
      WHERE id = ? AND ((status = 'pending' AND available_at <= ?)
                     OR (status = 'delivering' AND lease_until <= ?))
    `)
    const leased: LeasedOutboxEvent[] = []
    for (const row of rows) {
      const result = update.run(now + DELIVERY_LEASE_MS, now, row.id, now, now)
      if (result.changes !== 1) continue
      leased.push({
        id: row.id,
        authorizationId: row.authorization_id,
        payload: typeof row.payload === 'string' ? JSON.parse(row.payload) as Record<string, string | number> : row.payload as unknown as Record<string, string | number>,
        status: 'delivering',
        attempts: row.attempts + 1,
      })
    }
    return leased
  })
  return transaction.immediate()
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
  const identityHeaders = buildIdentityHeaders(
    config.internalSecret,
    { id: String(event.payload.target_owner_id), kind: 'user' },
    now,
  )
  try {
    const response = await fetcher(
      `${config.backendUrl.replace(/\/+$/, '')}/api/v1/internal/account-claims/events`,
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
    return { kind: 'rejected', errorCode: `backend_rejected_${response.status}` }
  } catch {
    return { kind: 'retry', errorCode: 'backend_unavailable' }
  }
}

async function updateEvent(
  db: AuthDatabase,
  eventId: string,
  status: 'pending' | 'delivered' | 'rejected',
  availableAt: number,
  errorCode: string | null,
): Promise<void> {
  if (db instanceof Pool) {
    await db.query(`
      UPDATE "auth_outbox"
      SET "status" = $1, "last_error_code" = $2, "available_at" = $3,
          "lease_until" = NULL, "delivered_at" = CASE WHEN $1 = 'delivered' THEN $3 ELSE NULL END,
          "updated_at" = $3
      WHERE "id" = $4 AND "status" = 'delivering'
    `, [status, errorCode, new Date(availableAt), eventId])
    return
  }
  db.prepare(`
    UPDATE auth_outbox
    SET status = ?, last_error_code = ?, available_at = ?, lease_until = NULL,
        delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE NULL END, updated_at = ?
    WHERE id = ? AND status = 'delivering'
  `).run(status, errorCode, availableAt, status, availableAt, availableAt, eventId)
}
