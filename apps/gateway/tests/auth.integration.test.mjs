import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'

import { createApp } from '../dist/main.js'
import { createAuth } from '../dist/auth/server.js'
import { loadConfig } from '../dist/config.js'

test('anonymous session is issued and config capabilities remain available through the Gateway', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-auth-'))
  const backend = createServer((request, response) => {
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
  const config = loadConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DB: path.join(dir, 'auth.sqlite'),
    NOTEBOOK_BACKEND_URL: `http://127.0.0.1:${backendAddress.port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  const origin = 'http://localhost:5173'
  try {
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
    const settings = await fetch(`${base}/api/v1/settings`, { headers: { origin, cookie } })
    assert.equal(settings.status, 403)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await new Promise((resolve, reject) => backend.close((error) => error ? reject(error) : resolve()))
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

test('email verification gates password sign-in and the user can revoke their own session', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-gateway-email-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const origin = 'http://localhost:5173'
  const email = `auth-${Date.now()}@example.test`
  const password = 'A-local-test-password-25!'
  const config = loadConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DB: path.join(dir, 'auth.sqlite'),
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
  })
  const { auth, db } = createAuth(config)
  const server = createServer(createApp(config, auth))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}`
  const verificationLogs = []
  const originalInfo = console.info
  try {
    console.info = (...args) => verificationLogs.push(args.join(' '))
    const signup = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Test Learner', email, password, callbackURL: `${origin}/auth/verify` }),
    })
    const signupBody = await signup.text()
    assert.equal(signup.status, 200, signupBody)
    const registered = JSON.parse(signupBody)
    assert.equal(registered.user.emailVerified, false)
    assert.equal(verificationLogs.length, 1)
    const link = verificationLogs[0].match(/https?:\/\/\S+/)?.[0]
    assert.ok(link, 'local mail adapter should expose a development verification URL')

    const blocked = await fetch(`${base}/api/auth/sign-in/email`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    assert.notEqual(blocked.status, 200)
    const verify = new URL(link)
    const verification = await fetch(`${base}${verify.pathname}${verify.search}`, { redirect: 'manual', headers: { origin } })
    assert.ok([200, 302, 303].includes(verification.status), `verify status ${verification.status}`)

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
    const sessions = JSON.parse(sessionsBody)
    assert.ok(sessions.some((item) => item.id === currentSession.session.id))
    const revoked = await fetch(`${base}/api/auth/revoke-session`, {
      method: 'POST', headers: { origin, cookie: currentCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ token: currentSession.session.token }),
    })
    assert.equal(revoked.status, 200)
    const expired = await fetch(`${base}/api/auth/get-session`, { headers: { origin, cookie: currentCookie } })
    assert.equal(await expired.json(), null)
  } finally {
    console.info = originalInfo
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})


