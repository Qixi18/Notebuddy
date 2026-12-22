import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer, get as httpGet } from 'node:http'
import test from 'node:test'
import { Pool } from 'pg'

import { createApp } from '../dist/main.js'
import { consumePostgresRateLimit, consumePostgresSlidingRateLimit, createAuth, prunePostgresRateLimits } from '../dist/auth/server.js'
import { loadConfig } from '../dist/config.js'
import { authTestDatabaseUrl, closeAuthPostgresTestDatabase, withAuthPostgres } from './postgres-test-database.mjs'

const nativeFetch = globalThis.fetch.bind(globalThis)
const pgTest = (name, fn) => withAuthPostgres(test, name, fn)
const query = (db, sql, values = []) => {
  let index = 0
  return db.query(sql.replace(/\?/g, () => `$${++index}`), values)
}
const firstRow = async (db, sql, values = []) => (await query(db, sql, values)).rows[0]
test.after(async () => { await closeAuthPostgresTestDatabase() })
const testConfig = (values) => loadConfig({
  ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
  AUTH_EMAIL_FROM: 'noreply@example.test',
  ...values,
})
function cookiePair(headers, name) {
  const value = headers.getSetCookie().find((item) => item.startsWith(`${name}=`))
  assert.ok(value, `${name} cookie should be present`)
  return value.split(';', 1)[0]
}
function cookieValue(headers, name) {
  return decodeURIComponent(cookiePair(headers, name).slice(name.length + 1))
}
function assertRequestSignature(request, secret) {
  const { headers, method, url } = request
  const pathname = new URL(url, 'http://backend.test').pathname
  const { 'x-nb-internal-principal': id, 'x-nb-internal-kind': kind, 'x-nb-internal-timestamp': timestamp } = headers
  assert.ok(id && kind && timestamp)
  const expected = createHmac('sha256', secret)
    .update(`internal-req-v2.${method}.${pathname}.${id}.${kind}.${timestamp}`).digest('hex')
  assert.equal(headers['x-nb-internal-request-signature'], expected)
}

const livePolicyUrls = new Set()
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.endsWith('/api/v1/internal/user-system/anonymous-policy') && !livePolicyUrls.has(url)) {
    return new Response(JSON.stringify({ allow_anonymous: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  return nativeFetch(input, init)
}

pgTest('PostgreSQL limits keep the last accepted request and never count denials', async () => {
  const db = new Pool({ connectionString: authTestDatabaseUrl })
  try {
    const consume = (now) => consumePostgresRateLimit(db, 'ba:window-test', 1000, 2, now)
    assert.equal((await consume(1000)).allowed, true)
    assert.equal((await consume(1900)).allowed, true)
    assert.deepEqual(await consume(2000), { allowed: false, retryAfter: 1 })
    assert.deepEqual(await consume(2800), { allowed: false, retryAfter: 1 })
    assert.deepEqual(await firstRow(db, 'SELECT "count", "lastRequest" FROM "rateLimit" WHERE "key" = ?', ['ba:window-test']),
      { count: 2, lastRequest: '1900' })
    assert.equal((await consume(2900)).allowed, true)
  } finally {
    await db.end()
  }
})

pgTest('PostgreSQL pre-limits expire each hit and prune only expired buckets', async () => {
  const db = new Pool({ connectionString: authTestDatabaseUrl, max: 2 })
  const now = 10_000_000
  try {
    const consume = (time) => consumePostgresSlidingRateLimit(db, 'pre:rolling-test', 1000, 2, time)
    assert.equal(await consume(now - 1500), true)
    assert.equal(await consume(now - 600), true)
    assert.equal(await consume(now - 500), true)
    assert.equal(await consume(now), false)
    assert.equal(await consume(now + 400), true)
    assert.equal(await consumePostgresSlidingRateLimit(db, 'pre:expired', 1000, 2, 1000), true)
    assert.equal(await prunePostgresRateLimits(db, now + 400), 1)
    assert.deepEqual((await query(db, 'SELECT "key" FROM "rateLimit"')).rows, [{ key: 'pre:rolling-test' }])

    const results = await Promise.all(Array.from({ length: 8 },
      () => consumePostgresSlidingRateLimit(db, 'pre:concurrent', 1000, 2, now)))
    assert.equal(results.filter(Boolean).length, 2)
  } finally {
    await db.end()
  }
})

pgTest('anonymous session is issued and config capabilities remain available through the Gateway', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-auth-'))
  let markSlowStreamAborted
  const slowStreamAborted = new Promise((resolve) => { markSlowStreamAborted = resolve })
  const backend = createServer((request, response) => {
    if (request.url === '/api/v1/slow-stream') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('data: started\n\n')
      const endTimer = setTimeout(() => response.end('data: completed\n\n'), 1_500)
      response.on('close', () => {
        clearTimeout(endTimer)
        if (!response.writableEnded) markSlowStreamAborted()
      })
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({
      path: request.url,
      principal: request.headers['x-nb-internal-principal'],
      kind: request.headers['x-nb-internal-kind'],
      signature: request.headers['x-nb-internal-signature'],
    }))
  })
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
  const backendAddress = backend.address()
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    NOTEBOOK_BACKEND_URL: `http://127.0.0.1:${backendAddress.port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const origin = 'http://localhost:5173'
  try {
    const preflight = await fetch(`${base}/api/v1/assets/test-id`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'range,if-range',
      },
    })
    assert.equal(preflight.status, 204)
    assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /If-Range/i)
    const signIn = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(signIn.status, 200, await signIn.text())
    const cookie = signIn.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    assert.match(cookie, /session_token/)
    const session = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    assert.equal(session.status, 200)
    const sessionBody = await session.json()
    assert.equal(Boolean(sessionBody.user?.isAnonymous), true)

    const capabilities = await fetch(`${base}/api/v1/config/capabilities`, { headers: { origin, cookie } })
    assert.equal(capabilities.status, 200, 'capabilities should be proxied to Backend, not blocked as an operator route')
    const forwarded = await capabilities.json()
    assert.equal(forwarded.path, '/api/v1/config/capabilities')
    assert.equal(forwarded.principal, sessionBody.user.id)
    assert.equal(forwarded.kind, 'anonymous')
    assert.ok(forwarded.signature)
    const changedAccount = await fetch(`${base}/api/v1/config/capabilities`, {
      headers: { origin, cookie, 'x-expected-user-id': 'another-account' },
    })
    assert.equal(changedAccount.status, 409)
    assert.deepEqual(await changedAccount.json(), {
      detail: { code: 'ACCOUNT_CHANGED', message: 'account changed; reload before retrying' },
    })
    const streamRequest = httpGet(`${base}/api/v1/slow-stream`, { headers: { origin, cookie } }, (streamResponse) => {
      streamResponse.once('data', () => streamResponse.destroy())
    })
    streamRequest.on('error', () => undefined)
    let abortTimeout
    const streamWasAborted = await Promise.race([
      slowStreamAborted.then(() => true),
      new Promise((resolve) => { abortTimeout = setTimeout(() => resolve(false), 800) }),
    ])
    clearTimeout(abortTimeout)
    assert.equal(streamWasAborted, true, 'disconnecting the browser must abort the upstream stream')
    const settings = await fetch(`${base}/api/v1/settings`, { headers: { origin, cookie } })
    assert.equal(settings.status, 403)
    const backupExport = await fetch(`${base}/api/v1/backups/export`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(backupExport.status, 403, 'ordinary users must not export whole-database backups')
    const courseBackups = await fetch(`${base}/api/v1/courses/not-a-real-course/backups`, { headers: { origin, cookie } })
    assert.equal(courseBackups.status, 403, 'ordinary users must not inspect operator backup records')
    const connectivityCheck = await fetch(`${base}/api/v1/config/test-connectivity`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(connectivityCheck.status, 403, 'ordinary users must not trigger provider diagnostics')
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await new Promise((resolve, reject) => backend.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('anonymous sessions can create a persisted claim authorization without submitting a source ID', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-auth-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const anonymous = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal(anonymous.status, 200, await anonymous.text())
    const cookie = anonymous.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const currentSession = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    const session = await currentSession.json()
    const body = JSON.stringify({ source_user_id: 'attacker-controlled' })
    const response = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body,
    })

    assert.equal(response.status, 201)
    const claimCookie = response.headers.getSetCookie().find((item) => item.startsWith('nb_claim_authorization='))
    assert.ok(claimCookie, 'claim authorization should be retained in an HttpOnly cookie')
    assert.match(claimCookie, /HttpOnly/i)
    assert.match(claimCookie, /Path=\/api\/v1\/account\/claims/i)
    assert.match(claimCookie, /SameSite=Lax/i)
    const authorization = await response.json()
    assert.equal('authorizationId' in authorization, false, 'claim authorization must not be exposed to browser storage')
    assert.equal(typeof authorization.expiresAt, 'string')
    const authorizationId = cookieValue(response.headers, 'nb_claim_authorization')
    assert.equal('sourceUserId' in authorization, false)
    const stored = await firstRow(db, `
      SELECT source_user_id, source_session_id, status
      FROM claim_authorizations WHERE id = ?
    `, [authorizationId])
    assert.equal(stored.source_user_id, session.user.id)
    assert.equal(stored.source_session_id, session.session.id)
    assert.equal(stored.status, 'pending')

    const repeated = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(repeated.status, 201)
    assert.equal('authorizationId' in await repeated.json(), false)
    assert.equal(cookieValue(repeated.headers, 'nb_claim_authorization'), authorizationId)

    const desktopAuthorization = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin: 'app://notebuddy', cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    const desktopCookie = desktopAuthorization.headers.getSetCookie()
      .find((item) => item.startsWith('nb_claim_authorization='))
    assert.ok(desktopCookie)
    assert.match(desktopCookie, /HttpOnly/i)
    assert.match(desktopCookie, /Secure/i)
    assert.match(desktopCookie, /SameSite=None/i)

    await query(db, 'UPDATE claim_authorizations SET expires_at = ? WHERE id = ?',
      [new Date(Date.now() - 1), authorizationId])
    const renewed = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(renewed.status, 201)
    const replacementId = cookieValue(renewed.headers, 'nb_claim_authorization')
    assert.notEqual(replacementId, authorizationId)
    assert.equal((await firstRow(db, 'SELECT status FROM claim_authorizations WHERE id = ?', [authorizationId])).status, 'expired')
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('claim confirmation consumes a live dual-identity authorization and enqueues its event atomically', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-outbox-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const signIn = async () => {
      const response = await fetch(`${base}/api/auth/sign-in/anonymous`, {
        method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
      })
      const cookie = response.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
      const sessionResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
      return { cookie, ...(await sessionResponse.json()) }
    }
    const source = await signIn()
    const target = await signIn()
    const authorizationResponse = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin, cookie: source.cookie, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(authorizationResponse.status, 201)
    const authorizationId = cookieValue(authorizationResponse.headers, 'nb_claim_authorization')
    const { confirmClaimAuthorization } = await import('../dist/auth/claim-authorization.js')
    assert.equal(typeof confirmClaimAuthorization, 'function')
    const preview = {
      sourceVersion: 1,
      targetVersion: 1,
      requestHash: 'a'.repeat(64),
      manifestVersion: 1,
      manifestHash: 'b'.repeat(64),
    }
    await assert.rejects(
      confirmClaimAuthorization(db, authorizationId, target.user.id, target.session.id, preview),
      { statusCode: 403 },
    )
    assert.equal((await firstRow(db, 'SELECT status FROM claim_authorizations WHERE id = ?', [authorizationId])).status, 'pending')
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM auth_outbox')).count), 0)
    await query(db, 'UPDATE "user" SET "isAnonymous" = false, "emailVerified" = true WHERE id = ?', [target.user.id])

    const first = await confirmClaimAuthorization(db, authorizationId, target.user.id, target.session.id, preview)
    const replay = await confirmClaimAuthorization(db, authorizationId, target.user.id, target.session.id, preview)

    assert.equal(first.id, replay.id)
    assert.equal(first.status, 'pending')
    // A duplicate confirmation must return the original event instead of
    // enqueueing a second migration or rebinding the authorization.
    assert.deepEqual(replay.payload, first.payload)
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM auth_outbox')).count), 1)
    const authRow = await firstRow(db, 'SELECT status, target_user_id FROM claim_authorizations WHERE id = ?', [authorizationId])
    assert.deepEqual(authRow, { status: 'consumed', target_user_id: target.user.id })
    const outbox = await firstRow(db, 'SELECT authorization_id, status, payload FROM auth_outbox WHERE id = ?', [first.id])
    assert.equal(outbox.authorization_id, authorizationId)
    assert.equal(outbox.status, 'pending')
    const event = typeof outbox.payload === 'string' ? JSON.parse(outbox.payload) : outbox.payload
    assert.equal(event.source_owner_id, source.user.id)
    assert.equal(event.target_owner_id, target.user.id)
    assert.equal(event.authorization_id, authorizationId)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('an expired source session releases the pending claim authorization', async () => {
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
  })
  const { db } = createAuth(config)
  const now = new Date()
  const later = new Date(now.getTime() + 3_600_000)
  const past = new Date(now.getTime() - 60_000)
  const userId = randomUUID()
  const oldSession = randomUUID()
  const newSession = randomUUID()
  try {
    await query(db, `
      INSERT INTO "user" ("id", "name", "email", "emailVerified", "isAnonymous", "createdAt", "updatedAt")
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [userId, 'anon', `${userId}@example.invalid`, false, true, now, now])
    await query(db, `
      INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId")
      VALUES (?, ?, ?, ?, ?, ?)
    `, [oldSession, later, `${oldSession}-token`, now, now, userId])

    const { createClaimAuthorization } = await import('../dist/auth/claim-authorization.js')
    const first = await createClaimAuthorization(db, userId, oldSession)

    // The anonymous session dies; the user returns with a new one.
    await query(db, 'UPDATE "session" SET "expiresAt" = ? WHERE "id" = ?', [past, oldSession])
    await query(db, `
      INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId")
      VALUES (?, ?, ?, ?, ?, ?)
    `, [newSession, later, `${newSession}-token`, now, now, userId])

    const second = await createClaimAuthorization(db, userId, newSession)
    assert.notEqual(second.id, first.id, 'a dead session must not block a new authorization')
    assert.equal(
      (await firstRow(db, 'SELECT status FROM claim_authorizations WHERE id = ?', [first.id])).status,
      'expired',
    )
  } finally {
    await db.end()
  }
})

pgTest('claim confirmation rejects an authorization whose source session was revoked', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-revoked-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const signIn = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const cookie = signIn.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const sourceResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    const source = await sourceResponse.json()
    const targetSignIn = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const targetCookie = targetSignIn.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const targetResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: targetCookie } })
    const target = await targetResponse.json()
    const authorizationResponse = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: '{}',
    })
    const authorizationId = cookieValue(authorizationResponse.headers, 'nb_claim_authorization')
    await query(db, 'UPDATE "user" SET "isAnonymous" = false, "emailVerified" = true WHERE id = ?', [target.user.id])
    await query(db, 'DELETE FROM "session" WHERE id = ?', [source.session.id])

    const { confirmClaimAuthorization } = await import('../dist/auth/claim-authorization.js')
    assert.equal(typeof confirmClaimAuthorization, 'function')
    await assert.rejects(confirmClaimAuthorization(db, authorizationId, target.user.id, target.session.id, {
      sourceVersion: 1,
      targetVersion: 1,
      requestHash: 'a'.repeat(64),
      manifestVersion: 1,
      manifestHash: 'b'.repeat(64),
    }), { statusCode: 409 })
    assert.equal((await firstRow(db, 'SELECT status FROM claim_authorizations WHERE id = ?', [authorizationId])).status, 'pending')
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM auth_outbox')).count), 0)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('claim preview resolves the source from its authorization and signs a private Backend request', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-preview-'))
  let backendRequest
  const backend = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    backendRequest = { method: request.method, url: request.url, headers: request.headers, body: Buffer.concat(chunks).toString() }
    response.setHeader('content-type', 'application/json')
    if (request.url?.startsWith('/api/v1/identity/claim-events/')) {
      response.end(JSON.stringify({
        event_id: request.url.split('/').pop(),
        claim_id: 'claim-test',
        claim_status: 'transferring',
        error_code: null,
        received_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }))
      return
    }
    if (request.url !== '/api/v1/internal/account-claims/preview') {
      response.writeHead(404).end()
      return
    }
    response.end(JSON.stringify({
      source_owner_id: JSON.parse(backendRequest.body).source_owner_id,
      target_owner_id: JSON.parse(backendRequest.body).target_owner_id,
      source_version: 1,
      target_version: 2,
      manifest_version: 1,
      manifest_hash: 'b'.repeat(64),
      ready: true,
      resource_counts: { courses: 1, notebooks: 1 },
      total_bytes: 0,
      active_job_count: 0,
      conflict_codes: [],
    }))
  })
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
  const backendAddress = backend.address()
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    NOTEBOOK_BACKEND_URL: `http://127.0.0.1:${backendAddress.port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const origin = 'http://localhost:5173'
  try {
    const sourceSignin = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const sourceCookie = sourceSignin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const source = await (await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: sourceCookie } })).json()
    const authorizationResponse = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST', headers: { origin, cookie: sourceCookie, 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal(authorizationResponse.status, 201)
    const claimCookie = cookiePair(authorizationResponse.headers, 'nb_claim_authorization')

    const targetSignin = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const targetCookie = targetSignin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const target = await (await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: targetCookie } })).json()
    await query(db, 'UPDATE "user" SET "isAnonymous" = false, "emailVerified" = true WHERE id = ?', [target.user.id])

    const availabilityUrl = `${base}/api/v1/account/claims/availability`
    const missing = await fetch(availabilityUrl, { headers: { origin, cookie: targetCookie } })
    assert.equal(missing.status, 200)
    assert.deepEqual(await missing.json(), { available: false })
    const available = await fetch(availabilityUrl, { headers: { origin, cookie: `${targetCookie}; ${claimCookie}` } })
    assert.equal(available.status, 200)
    assert.equal(available.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await available.json(), { available: true })
    assert.equal(backendRequest, undefined)

    const response = await fetch(`${base}/api/v1/account/claims/preview`, {
      method: 'POST',
      headers: { origin, cookie: `${targetCookie}; ${claimCookie}` },
      body: undefined,
    })

    const responseText = await response.text()
    assert.equal(response.status, 200, responseText)
    const payload = JSON.parse(responseText)
    assert.equal(payload.source_owner_id, source.user.id)
    assert.equal(payload.target_owner_id, target.user.id)
    assert.equal(backendRequest.url, '/api/v1/internal/account-claims/preview')
    assert.deepEqual(JSON.parse(backendRequest.body), {
      source_owner_id: source.user.id,
      target_owner_id: target.user.id,
    })
    const timestamp = backendRequest.headers['x-nb-claim-timestamp']
    const expectedSignature = createHmac('sha256', config.internalSecret)
      .update(`account-claim-preview-v1.${timestamp}.${backendRequest.body}`)
      .digest('hex')
    assert.equal(backendRequest.headers['x-nb-claim-signature'], expectedSignature)
    assert.equal(backendRequest.headers['x-nb-internal-principal'], target.user.id)
    assertRequestSignature(backendRequest, config.internalSecret)

    const confirmation = await fetch(`${base}/api/v1/account/claims/confirm`, {
      method: 'POST',
      headers: { origin, cookie: `${targetCookie}; ${claimCookie}` },
    })
    assert.equal(confirmation.status, 202)
    assertRequestSignature(backendRequest, config.internalSecret)
    const confirmationBody = await confirmation.json()
    assert.equal(typeof confirmationBody.eventId, 'string')
    const spent = await fetch(availabilityUrl, { headers: { origin, cookie: `${targetCookie}; ${claimCookie}` } })
    assert.deepEqual(await spent.json(), { available: false })
    const stalePreview = await fetch(`${base}/api/v1/account/claims/preview`, {
      method: 'POST',
      headers: { origin, cookie: `${targetCookie}; ${claimCookie}` },
    })
    assert.equal(stalePreview.status, 409)
    assert.equal((await stalePreview.json()).detail.code, 'CLAIM_AUTHORIZATION_UNAVAILABLE')
    assert.ok(confirmation.headers.getSetCookie().some((item) =>
      item.startsWith('nb_claim_authorization=') && /Expires=Thu, 01 Jan 1970/i.test(item),
    ), 'confirmation should clear the one-time authorization cookie')
    assert.equal((await firstRow(db, 'SELECT status FROM claim_authorizations WHERE id = ?',
      [decodeURIComponent(claimCookie.slice('nb_claim_authorization='.length))])).status, 'consumed')

    // A client that lost the first response retries with the same cookie. The
    // route must answer with the original event and must not enqueue a second
    // migration, even though the authorization is no longer pending.
    const replay = await fetch(`${base}/api/v1/account/claims/confirm`, {
      method: 'POST',
      headers: { origin, cookie: `${targetCookie}; ${claimCookie}` },
    })
    const replayText = await replay.text()
    assert.equal(replay.status, 202, replayText)
    assert.equal(JSON.parse(replayText).eventId, confirmationBody.eventId)
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM auth_outbox')).count), 1)

    // Another registered account cannot reuse the consumed authorization.
    const strangerSignin = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const strangerCookie = strangerSignin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const stranger = await (await fetch(`${base}/api/auth/get-session`, {
      headers: { origin, cookie: strangerCookie },
    })).json()
    await query(db, 'UPDATE "user" SET "isAnonymous" = false, "emailVerified" = true WHERE id = ?', [stranger.user.id])
    const hijack = await fetch(`${base}/api/v1/account/claims/confirm`, {
      method: 'POST',
      headers: { origin, cookie: `${strangerCookie}; ${claimCookie}` },
    })
    assert.equal(hijack.status, 409)
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM auth_outbox')).count), 1)

    // Event-level status is readable by both parties and only by them.
    const eventStatus = await fetch(`${base}/api/v1/account/claims/events/${confirmationBody.eventId}`, {
      headers: { origin, cookie: targetCookie },
    })
    const eventBody = await eventStatus.json()
    assert.equal(eventStatus.status, 200)
    assert.equal(eventBody.eventId, confirmationBody.eventId)
    assert.equal(eventBody.outboxStatus, 'pending')
    assert.equal(eventBody.claim.claim_status, 'transferring')
    assertRequestSignature(backendRequest, config.internalSecret)

    const strangerView = await fetch(`${base}/api/v1/account/claims/events/${confirmationBody.eventId}`, {
      headers: { origin, cookie: strangerCookie },
    })
    assert.equal(strangerView.status, 404)
    assert.equal(strangerView.headers.get('cache-control'), 'no-store')
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await new Promise((resolve, reject) => backend.close((error) => error ? reject(error) : resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('unauthenticated requests cannot create anonymous-source claim authorizations', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-owner-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const response = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 401)
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM claim_authorizations')).count), 0)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('formal sessions cannot create anonymous-source claim authorizations', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-claim-formal-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const anonymous = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
    })
    const cookie = anonymous.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const sessionResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    const session = await sessionResponse.json()
    await query(db, 'UPDATE "user" SET "isAnonymous" = false, "emailVerified" = true WHERE id = ?', [session.user.id])

    const response = await fetch(`${base}/api/v1/account/claims/authorize`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: '{}',
    })
    assert.equal(response.status, 403)
    assert.equal(Number((await firstRow(db, 'SELECT count(*) AS count FROM claim_authorizations')).count), 0)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('email verification gates password sign-in and the user can revoke their own session', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-email-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const email = `auth-${Date.now()}@example.test`
  const password = 'A-local-test-password-25!'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const sentEmails = []
  const { auth, db } = createAuth(config, { sendMail: async (message) => { sentEmails.push(message) } })
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const signup = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.2' },
      body: JSON.stringify({ name: 'Test Learner', email, password, callbackURL: `${origin}/auth/verify` }),
    })
    const signupBody = await signup.text()
    assert.equal(signup.status, 200, signupBody)
    const signupCookie = signup.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const registered = JSON.parse(signupBody)
    assert.equal(registered.user.emailVerified, false)
    assert.equal(sentEmails.length, 1)
    assert.match(sentEmails[0].subject, /注册邮箱验证/)
    assert.match(sentEmails[0].otp, /^\d{6}$/)
    assert.equal(signupBody.includes(sentEmails[0].otp), false)

    const blocked = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.notEqual(blocked.status, 200)
    const verification = await fetch(`${base}/api/auth/email-otp/verify-email`, {
      method: 'POST', headers: { origin, cookie: signupCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: sentEmails[0].otp }),
    })
    assert.equal(verification.status, 200, await verification.text())
    const legacySendLink = await fetch(`${base}/api/auth/send-verification-email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    assert.equal(legacySendLink.status, 404)

    const signin = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.equal(signin.status, 200, await signin.text())
    const cookie = signin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const sessionResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    const session = await sessionResponse.json()
    assert.equal(session.user.emailVerified, true)
    const changedPassword = await fetch(`${base}/api/auth/change-password`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: password, newPassword: `${password}Changed!`, revokeOtherSessions: true }),
    })
    assert.equal(changedPassword.status, 200, await changedPassword.text())
    const changedCookie = changedPassword.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ') || cookie
    const activeCookie = changedCookie.split('; ').length ? changedCookie : cookie
    const oldPasswordSignIn = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.notEqual(oldPasswordSignIn.status, 200)
    const newPasswordSignIn = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: `${password}Changed!` }),
    })
    assert.equal(newPasswordSignIn.status, 200, await newPasswordSignIn.text())
    const currentCookie = newPasswordSignIn.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const currentResponse = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: currentCookie } })
    const currentSession = await currentResponse.json()
    const sessionsResponse = await fetch(`${base}/api/auth/list-sessions`, { headers: { origin, cookie: currentCookie } })
    const sessionsBody = await sessionsResponse.text()
    assert.equal(sessionsResponse.status, 200, sessionsBody)
    assert.equal(sessionsResponse.headers.get('cache-control'), 'no-store')
    const sessions = JSON.parse(sessionsBody)
    assert.ok(sessions.some((item) => item.id === currentSession.session.id))
    assert.ok(sessions.every((item) => !('token' in item)), 'raw session tokens must not reach the browser')
    const mismatch = await fetch(`${base}/api/auth/list-sessions`, {
      headers: { origin, cookie: currentCookie, 'x-expected-user-id': 'another-account' },
    })
    assert.equal(mismatch.status, 409)
    assert.equal((await mismatch.json()).detail.code, 'ACCOUNT_CHANGED')
    await query(db, `UPDATE "session" SET "createdAt" = now() - interval '25 hours' WHERE id = ?`, [currentSession.session.id])
    for (const route of ['list-sessions', 'revoke-session']) {
      const response = await fetch(`${base}/api/auth/${route}`, {
        headers: { origin, cookie: currentCookie, 'content-type': 'application/json' },
        ...(route === 'revoke-session' ? { method: 'POST', body: JSON.stringify({ sessionId: currentSession.session.id }) } : {}),
      })
      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), {
        detail: { code: 'SESSION_NOT_FRESH', message: '为了保护账户安全，请重新登录后管理登录设备。' },
      })
    }
    await query(db, 'UPDATE "session" SET "createdAt" = now() WHERE id = ?', [currentSession.session.id])
    const revoked = await fetch(`${base}/api/auth/revoke-session`, {
      method: 'POST', headers: { origin, cookie: currentCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: currentSession.session.id }),
    })
    assert.equal(revoked.status, 200)
    assert.ok(revoked.headers.getSetCookie().some((cookie) => /session_token/i.test(cookie)))
    const expired = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: currentCookie } })
    assert.equal(await expired.json(), null)

    const sentBeforeReset = sentEmails.length
    const resetRequested = await fetch(`${base}/api/auth/email-otp/request-password-reset`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    const resetRequestedText = await resetRequested.text()
    assert.equal(resetRequested.status, 200, resetRequestedText)
    assert.equal(sentEmails.length, sentBeforeReset + 1)
    assert.match(sentEmails.at(-1).subject, /密码重置/)
    assert.match(sentEmails.at(-1).otp, /^\d{6}$/)
    const unknownReset = await fetch(`${base}/api/auth/email-otp/request-password-reset`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: `missing-${Date.now()}@example.test` }),
    })
    assert.equal(unknownReset.status, 200)
    assert.equal(sentEmails.length, sentBeforeReset + 1, 'unknown addresses must not trigger a reset email')

    const resetPassword = `${password}Reset!`
    const reset = await fetch(`${base}/api/auth/email-otp/reset-password`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: sentEmails.at(-1).otp, password: resetPassword }),
    })
    assert.equal(reset.status, 200, await reset.text())
    const oldSession = await fetch(`${base}/api/auth/get-session`, {
      headers: { origin, cookie: currentCookie },
    })
    assert.equal(await oldSession.json(), null, 'password reset must revoke existing sessions')
    const replay = await fetch(`${base}/api/auth/email-otp/reset-password`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: sentEmails.at(-1).otp, password: `${resetPassword}Again!` }),
    })
    assert.notEqual(replay.status, 200, 'a consumed reset token must not be reusable')
    const resetSignin = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: resetPassword }),
    })
    assert.equal(resetSignin.status, 200, await resetSignin.text())
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('changing a verified email requires confirming the old address before verifying the new one', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-change-email-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const email = `change-${Date.now()}@example.test`
  const newEmail = `changed-${Date.now()}@example.test`
  const password = 'A-local-test-password-25!'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const sentEmails = []
  const { auth, db } = createAuth(config, { sendMail: async (message) => { sentEmails.push(message) } })
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const signup = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.2' },
      body: JSON.stringify({ name: 'Email Change Learner', email, password, callbackURL: `${origin}/auth/verify` }),
    })
    const signupBody = await signup.text()
    assert.equal(signup.status, 200, signupBody)
    const signupCookie = signup.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    assert.match(sentEmails.at(-1).otp, /^\d{6}$/)
    const emailVerified = await fetch(`${base}/api/auth/email-otp/verify-email`, {
      method: 'POST', headers: { origin, cookie: signupCookie, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.2' },
      body: JSON.stringify({ email, otp: sentEmails.at(-1).otp }),
    })
    assert.equal(emailVerified.status, 200, await emailVerified.text())
    const signin = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.2' },
      body: JSON.stringify({ email, password }),
    })
    assert.equal(signin.status, 200, await signin.text())
    const cookie = signin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    sentEmails.length = 0

    const change = await fetch(`${base}/api/auth/change-email`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.2' },
      body: JSON.stringify({ newEmail, callbackURL: `${origin}/account` }),
    })
    assert.equal(change.status, 200, await change.text())
    assert.equal(sentEmails.length, 1, 'a confirmation must be sent to the current address first')
    const confirmOld = sentEmails[0].url
    assert.ok(confirmOld)

    const oldSession = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    assert.equal((await oldSession.json()).user.email, email)
    const oldConfirmation = new URL(confirmOld)
    await fetch(`${base}${oldConfirmation.pathname}${oldConfirmation.search}`, {
      redirect: 'manual', headers: { origin, cookie },
    })
    assert.equal(sentEmails.length, 2, 'old address confirmation must trigger verification at the new address')
    const verifyNew = sentEmails[1].url
    assert.ok(verifyNew)
    const stillOld = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    assert.equal((await stillOld.json()).user.email, email)

    const newVerification = new URL(verifyNew)
    await fetch(`${base}${newVerification.pathname}${newVerification.search}`, {
      redirect: 'manual', headers: { origin, cookie },
    })
    const updatedSession = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    assert.equal((await updatedSession.json()).user.email, newEmail)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
    await rm(dir, { recursive: true, force: true })
  }
})

pgTest('account deletion enforces X-Expected-User-Id, fresh registered session, and full OTP verification cleanup (H2/M3/M4)', async () => {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const backendCalls = []
  const backend = createServer((request, response) => {
    backendCalls.push({ method: request.method, url: request.url, headers: request.headers })
    response.writeHead(202, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ deletion_id: 'del-1', status: 'pending' }))
  })
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
  const backendPort = backend.address().port
  const origin = 'http://localhost:5173'
  const email = `delete-guard-${Date.now()}@example.test`
  const password = 'Delete-Guard-Password-25!'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
    NOTEBOOK_BACKEND_URL: `http://127.0.0.1:${backendPort}`,
  })
  const sent = []
  const { auth, db } = createAuth(config, { sendMail: async (message) => { sent.push(message) } })
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const signup = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Delete Guard', email, password }),
    })
    assert.equal(signup.status, 200)
    const signupCookie = signup.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const verify = await fetch(`${base}/api/auth/email-otp/verify-email`, {
      method: 'POST', headers: { origin, cookie: signupCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: sent.at(-1).otp }),
    })
    assert.equal(verify.status, 200)
    const signin = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.equal(signin.status, 200)
    const cookie = signin.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')
    const sessionResp = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie } })
    const sessionJson = await sessionResp.json()
    assert.equal('token' in (sessionJson.session ?? {}), false, 'get-session must not expose raw session token')
    const userId = sessionJson.user.id

    // Mismatched X-Expected-User-Id must be blocked with 409 ACCOUNT_CHANGED before hitting Backend.
    const mismatch = await fetch(`${base}/api/v1/identity/deletion`, {
      method: 'POST',
      headers: { origin, cookie, 'x-expected-user-id': 'stale-other-account' },
    })
    assert.equal(mismatch.status, 409)
    assert.equal((await mismatch.json())?.detail?.code, 'ACCOUNT_CHANGED')
    assert.equal(backendCalls.length, 0)

    // Stale session (> 15 min old) must require fresh authentication for registered deletion.
    await query(db, 'UPDATE "session" SET "createdAt" = $1 WHERE "userId" = $2', [new Date(Date.now() - 20 * 60 * 1000), userId])
    const stale = await fetch(`${base}/api/v1/identity/deletion`, {
      method: 'POST',
      headers: { origin, cookie, 'x-expected-user-id': userId },
    })
    assert.equal(stale.status, 403)
    assert.equal((await stale.json())?.detail?.code, 'REAUTH_REQUIRED')
    assert.equal(backendCalls.length, 0)

    // Fresh session with matching X-Expected-User-Id succeeds.
    await query(db, 'UPDATE "session" SET "createdAt" = $1 WHERE "userId" = $2', [new Date(), userId])
    const ok = await fetch(`${base}/api/v1/identity/deletion`, {
      method: 'POST',
      headers: { origin, cookie, 'x-expected-user-id': userId },
    })
    assert.equal(ok.status, 202)
    assert.equal(backendCalls.length, 1)
    assertRequestSignature(backendCalls[0], config.internalSecret)

    // M3: anonymizeAuthAccount must clear purpose-prefixed Better Auth OTP verification rows.
    const { anonymizeAuthAccount, sweepExpiredAuthOnlyGuests } = await import('../dist/auth/account-deletion.js')
    await query(
      db,
      `INSERT INTO "verification" (id, identifier, value, "expiresAt", "createdAt", "updatedAt")
       VALUES ('v-1', $1, 'hash', $3, $4, $4), ('v-2', $2, 'hash', $3, $4, $4)`,
      [`sign-in-otp-${email}`, `forget-password-otp-${email}`, new Date(Date.now() + 60_000), new Date()],
    )
    await anonymizeAuthAccount(db, userId)
    const remainingVerifications = await query(
      db,
      'SELECT count(*) AS count FROM "verification" WHERE identifier LIKE $1',
      [`%${email}%`],
    )
    assert.equal(Number(remainingVerifications.rows[0].count), 0)

    // M4: sweepExpiredAuthOnlyGuests retires stale anonymous accounts while sparing active guests.
    const oldDate = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000)
    await query(
      db,
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", "isAnonymous")
       VALUES ('expired-guest-1', 'Old Guest', 'old-guest@anonymous.placeholder.invalid', false, $1, $1, true)`,
      [oldDate],
    )
    const swept = await sweepExpiredAuthOnlyGuests(db, 90, new Date())
    assert.equal(swept, 1)
    const tombstoned = await firstRow(db, 'SELECT email FROM "user" WHERE id = $1', ['expired-guest-1'])
    assert.match(tombstoned.email, /@deleted\.notebuddy\.invalid$/)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await new Promise((resolve, reject) => backend.close((error) => error ? reject(error) : resolve()))
    await db.end()
  }
})

pgTest('spoofed X-Forwarded-For headers do not bypass auth rate limiting when trustProxy is disabled (H8)', async () => {
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config, { sendMail: async () => undefined })
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const statuses = []
    for (let i = 1; i <= 6; i += 1) {
      const response = await fetch(`${base}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          origin,
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${i}`,
        },
        body: JSON.stringify({ email: 'nobody@example.test', password: 'Wrong-Password-123!' }),
      })
      statuses.push(response.status)
    }
    assert.equal(statuses.at(-1), 429, `6th sign-in attempt must be rate-limited even with rotated X-Forwarded-For, got: ${statuses}`)
    const persistedLimits = await query(db, 'SELECT key, count FROM "rateLimit" WHERE key LIKE $1', ['ba:%'])
    assert.ok(persistedLimits.rows.length > 0, 'rate limits must be persisted in PostgreSQL rateLimit table')
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await db.end()
  }
})

pgTest('public-config exposes anonymous policy and proxied calls include request-bound HMAC v2 header', async () => {
  const seenHeaders = []
  let allowAnonymous = true
  const backend = createServer((req, res) => {
    seenHeaders.push({ method: req.method, url: req.url, headers: { ...req.headers } })
    if (req.url === '/api/v1/internal/user-system/anonymous-policy') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ allow_anonymous: allowAnonymous }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
  const backendPort = backend.address().port
  const policyUrl = `http://127.0.0.1:${backendPort}/api/v1/internal/user-system/anonymous-policy`
  livePolicyUrls.add(policyUrl)
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const config = testConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
    NOTEBOOK_BACKEND_URL: `http://127.0.0.1:${backendPort}`,
  })
  const { auth, db } = createAuth(config, { sendMail: async () => undefined })
  const server = createServer(createApp(config, auth, db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  try {
    const pub1 = await fetch(`${base}/api/auth/public-config`, { headers: { origin } })
    assert.equal(pub1.status, 200)
    assert.deepEqual(await pub1.json(), { allowAnonymous: true })

    const anon = await fetch(`${base}/api/auth/sign-in/anonymous`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(anon.status, 200)
    const cookie = anon.headers.getSetCookie().map((item) => item.split(';', 1)[0]).join('; ')

    const proxied = await fetch(`${base}/api/v1/courses/%E6%A3%AE%E6%9E%97?limit=5`, { headers: { origin, cookie } })
    assert.equal(proxied.status, 200)
    const call = seenHeaders.find((item) => item.url === '/api/v1/courses/%E6%A3%AE%E6%9E%97?limit=5')
    assert.ok(call, 'proxied backend call must be observed')
    assertRequestSignature(call, config.internalSecret)

    // A new app has no cached policy from the enabled case.
    allowAnonymous = false
    const disabled = createServer(createApp(config, auth, db))
    await new Promise((resolve) => disabled.listen(0, '127.0.0.1', resolve))
    try {
      const disabledBase = `http://127.0.0.1:${disabled.address().port}`
      const policy = await fetch(`${disabledBase}/api/auth/public-config`, { headers: { origin } })
      assert.equal(policy.status, 200)
      assert.deepEqual(await policy.json(), { allowAnonymous: false })
      const denied = await fetch(`${disabledBase}/api/auth/sign-in/anonymous`, { method: 'POST', headers: { origin } })
      assert.equal(denied.status, 403)
    } finally {
      await new Promise((resolve, reject) => disabled.close((error) => error ? reject(error) : resolve()))
    }
  } finally {
    livePolicyUrls.delete(policyUrl)
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await new Promise((resolve, reject) => backend.close((error) => error ? reject(error) : resolve()))
    await db.end()
  }
})
