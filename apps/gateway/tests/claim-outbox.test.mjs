import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test from 'node:test'

import Database from 'better-sqlite3'

import { AUTH_SCHEMA_SQL } from '../dist/auth/schema.js'
import { verifyIdentity } from '../dist/identity/resolve.js'

const outboxModule = await import('../dist/auth/claim-outbox.js').catch(() => null)
const SECRET = 'outbox-test-internal-secret-value'

function makeDatabase(now) {
  const db = new Database(':memory:')
  db.exec(AUTH_SCHEMA_SQL)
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
  const user = db.prepare(`
    INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `)
  user.run('source-anonymous-1', 'Source', 'source@example.test', 0, now, now, 1)
  user.run('target-user-1', 'Target', 'target@example.test', 1, now, now, 0)
  db.prepare(`
    INSERT INTO claim_authorizations
      (id, source_user_id, source_session_id, target_user_id, status, expires_at, created_at)
    VALUES (?, ?, ?, ?, 'consumed', ?, ?)
  `).run('authorization-outbox-1', 'source-anonymous-1', 'source-session-1', 'target-user-1', now + 60_000, now)
  db.prepare(`
    INSERT INTO auth_outbox
      (id, authorization_id, event_type, payload, status, attempts, available_at, created_at, updated_at)
    VALUES (?, ?, 'account_claim_authorized', ?, 'pending', 0, ?, ?, ?)
  `).run(payload.event_id, payload.authorization_id, JSON.stringify(payload), now, now, now)
  return { db, payload }
}

test('claim outbox signs the exact event body and sends it with the authenticated target identity', async () => {
  assert.ok(outboxModule, 'durable claim outbox sender is missing')
  const now = Date.now()
  const { db, payload } = makeDatabase(now)
  let received
  const fetcher = async (url, init) => {
    received = { url, init }
    return new Response(null, { status: 202 })
  }
  try {
    const result = await outboxModule.flushClaimOutbox(
      db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      fetcher,
      now,
    )
    assert.deepEqual(result, { delivered: 1, retryable: 0, rejected: 0 })
    assert.equal(received.url, 'http://backend.test/api/v1/internal/account-claims/events')
    const body = received.init.body
    assert.equal(body, JSON.stringify(payload))
    const timestamp = received.init.headers['x-nb-claim-timestamp']
    assert.equal(received.init.headers['x-nb-claim-signature'], createHmac('sha256', SECRET)
      .update(`account-claim-v1.${timestamp}.${body}`).digest('hex'))
    assert.deepEqual(verifyIdentity(SECRET, received.init.headers), {
      id: payload.target_owner_id,
      kind: 'user',
    })
    const stored = db.prepare('SELECT status, attempts, delivered_at FROM auth_outbox WHERE id = ?')
      .get(payload.event_id)
    assert.equal(stored.status, 'delivered')
    assert.equal(stored.attempts, 1)
    assert.equal(stored.delivered_at, now)
  } finally {
    db.close()
  }
})

test('claim outbox retries transient failures and permanently rejects backend 4xx', async () => {
  assert.ok(outboxModule, 'durable claim outbox sender is missing')
  const now = Date.now()
  const transient = makeDatabase(now)
  const permanent = makeDatabase(now)
  try {
    const retry = await outboxModule.flushClaimOutbox(
      transient.db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 503 }),
      now,
    )
    assert.deepEqual(retry, { delivered: 0, retryable: 1, rejected: 0 })
    const waiting = transient.db.prepare('SELECT status, attempts, last_error_code, available_at FROM auth_outbox')
      .get()
    assert.equal(waiting.status, 'pending')
    assert.equal(waiting.attempts, 1)
    assert.equal(waiting.last_error_code, 'backend_unavailable')
    assert.ok(waiting.available_at > now)
    const recovered = await outboxModule.flushClaimOutbox(
      transient.db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 202 }),
      waiting.available_at,
    )
    assert.deepEqual(recovered, { delivered: 1, retryable: 0, rejected: 0 })
    const delivered = transient.db.prepare('SELECT status, attempts FROM auth_outbox').get()
    assert.equal(delivered.status, 'delivered')
    assert.equal(delivered.attempts, 2)

    const rejected = await outboxModule.flushClaimOutbox(
      permanent.db,
      { backendUrl: 'http://backend.test', internalSecret: SECRET },
      async () => new Response(null, { status: 409 }),
      now,
    )
    assert.deepEqual(rejected, { delivered: 0, retryable: 0, rejected: 1 })
    const failed = permanent.db.prepare('SELECT status, last_error_code FROM auth_outbox').get()
    assert.equal(failed.status, 'rejected')
    assert.equal(failed.last_error_code, 'backend_rejected_409')
  } finally {
    transient.db.close()
    permanent.db.close()
  }
})
