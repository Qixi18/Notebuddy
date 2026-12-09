import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { Pool } from 'pg'

import { verifyIdentity } from '../dist/identity/resolve.js'
import {
  authTestDatabaseUrl,
  closeAuthPostgresTestDatabase,
  prepareAuthPostgresTestDatabase,
  resetAuthPostgresTestDatabase,
  withAuthPostgres,
} from './postgres-test-database.mjs'

const SECRET = 'outbox-test-internal-secret-value'
const pgTest = (name, fn) => withAuthPostgres(test, name, fn)
test.after(async () => { await closeAuthPostgresTestDatabase() })

async function makeDatabase(now) {
  await prepareAuthPostgresTestDatabase()
  const db = new Pool({ connectionString: authTestDatabaseUrl, max: 1 })
  const payload = {
    event_id: 'event-outbox-1',
    authorization_id: 'authorization-outbox-1',
    source_owner_id: 'source-anonymous-1',
    target_owner_id: 'target-user-1',
    source_version: 1,
    target_version: 1,
    idempotency_key: 'claim:authorization-outbox-1',
    request_hash: 'a'.repeat(64),
    manifest_version: 1,
    manifest_hash: 'b'.repeat(64),
  }
  await db.query(`
    INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", "isAnonymous")
    VALUES ('source-anonymous-1', 'Source', 'source@example.test', false, $1, $1, true),
           ('target-user-1', 'Target', 'target@example.test', true, $1, $1, false)
  `, [new Date(now)])
  await db.query(`
    INSERT INTO claim_authorizations
      (id, source_user_id, source_session_id, target_user_id, status, expires_at, created_at)
    VALUES ($1, $2, 'source-session-1', $3, 'consumed', $4, $5)
  `, [payload.authorization_id, payload.source_owner_id, payload.target_owner_id,
    new Date(now + 60_000), new Date(now)])
  await db.query(`
    INSERT INTO auth_outbox
      (id, authorization_id, event_type, payload, status, attempts, available_at, created_at, updated_at)
    VALUES ($1, $2, 'account_claim_authorized', $3::jsonb, 'pending', 0, $4, $4, $4)
  `, [payload.event_id, payload.authorization_id, JSON.stringify(payload), new Date(now)])
  return { db, payload }
}

pgTest('claim outbox signs the exact event body and sends it with the authenticated target identity', async () => {
  const outboxModule = await import('../dist/auth/claim-outbox.js')
  const now = Date.now()
  const { db, payload } = await makeDatabase(now)
  let received
  try {
    const result = await outboxModule.flushClaimOutbox(
      db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async (url, init) => { received = { url, init }; return new Response(null, { status: 202 }) },
      now,
    )
    assert.deepEqual(result, { delivered: 1, retryable: 0, rejected: 0 })
    assert.equal(received.url, 'http://backend.test/api/v1/internal/account-claims/events')
    const body = received.init.body
    assert.deepEqual(JSON.parse(body), payload)
    const timestamp = received.init.headers['x-nb-claim-timestamp']
    assert.equal(received.init.headers['x-nb-claim-signature'], createHmac('sha256', SECRET)
      .update(`account-claim-v1.${timestamp}.${body}`).digest('hex'))
    const identity = received.init.headers
    assert.equal(identity['x-nb-internal-request-signature'], createHmac('sha256', SECRET)
      .update(`internal-req-v2.POST./api/v1/internal/account-claims/events.${identity['x-nb-internal-principal']}.user.${identity['x-nb-internal-timestamp']}`)
      .digest('hex'))
    assert.deepEqual(verifyIdentity(SECRET, received.init.headers), {
      id: payload.target_owner_id,
      kind: 'user',
    })
    const stored = (await db.query('SELECT status, attempts, delivered_at FROM auth_outbox WHERE id = $1', [payload.event_id])).rows[0]
    assert.equal(stored.status, 'delivered')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.delivered_at.getTime(), now)
  } finally { await db.end() }
})

pgTest('claim outbox retries transient failures and permanently rejects backend 4xx', async () => {
  const outboxModule = await import('../dist/auth/claim-outbox.js')
  const now = Date.now()
  const transient = await makeDatabase(now)
  try {
    const retry = await outboxModule.flushClaimOutbox(
      transient.db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 503 }),
      now,
    )
    assert.deepEqual(retry, { delivered: 0, retryable: 1, rejected: 0 })
    const waiting = (await transient.db.query('SELECT status, attempts, last_error_code, available_at FROM auth_outbox')).rows[0]
    assert.equal(waiting.status, 'pending')
    assert.equal(waiting.attempts, 1)
    assert.equal(waiting.last_error_code, 'backend_unavailable')
    assert.ok(waiting.available_at.getTime() > now)
    const recovered = await outboxModule.flushClaimOutbox(
      transient.db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 202 }),
      waiting.available_at.getTime(),
    )
    assert.deepEqual(recovered, { delivered: 1, retryable: 0, rejected: 0 })
    const delivered = (await transient.db.query('SELECT status, attempts FROM auth_outbox')).rows[0]
    assert.equal(delivered.status, 'delivered')
    assert.equal(delivered.attempts, 2)

    await resetAuthPostgresTestDatabase()
    const permanent = await makeDatabase(now)
    try {
      const rejected = await outboxModule.flushClaimOutbox(
        permanent.db,
        { backendUrl: 'http://backend.test', internalSecret: SECRET },
        async () => new Response(null, { status: 409 }),
        now,
      )
      assert.deepEqual(rejected, { delivered: 0, retryable: 0, rejected: 1 })
      const failed = (await permanent.db.query('SELECT status, last_error_code FROM auth_outbox')).rows[0]
      assert.equal(failed.status, 'rejected')
      assert.equal(failed.last_error_code, 'backend_rejected_409')
    } finally { await permanent.db.end() }
  } finally { await transient.db.end() }
})

pgTest('claim outbox lease fence prevents a stale delivery attempt from overwriting a newer lease', async () => {
  const outboxModule = await import('../dist/auth/claim-outbox.js')
  const now = Date.now()
  const { db, payload } = await makeDatabase(now)
  try {
    let releaseStale
    const staleGate = new Promise((resolve) => { releaseStale = resolve })
    const staleRun = outboxModule.flushClaimOutbox(
      db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => {
        await staleGate
        return new Response(null, { status: 409 })
      },
      now,
    )
    // Wait until the first worker has leased attempt=1.
    for (let i = 0; i < 20; i += 1) {
      const row = (await db.query('SELECT status, attempts FROM auth_outbox WHERE id = $1', [payload.event_id])).rows[0]
      if (row.status === 'delivering' && row.attempts === 1) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    // After the lease expires, a second worker re-leases attempt=2 and succeeds.
    const later = now + 35_000
    const newerResult = await outboxModule.flushClaimOutbox(
      db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 202 }),
      later,
    )
    assert.deepEqual(newerResult, { delivered: 1, retryable: 0, rejected: 0 })

    // Now the stale attempt=1 finishes with 409; it MUST NOT overwrite delivered state.
    releaseStale()
    const staleResult = await staleRun
    assert.deepEqual(staleResult, { delivered: 0, retryable: 0, rejected: 0 })
    const finalRow = (await db.query('SELECT status, attempts, last_error_code FROM auth_outbox WHERE id = $1', [payload.event_id])).rows[0]
    assert.equal(finalRow.status, 'delivered')
    assert.equal(finalRow.attempts, 2)
    assert.equal(finalRow.last_error_code, null)
  } finally { await db.end() }
})
