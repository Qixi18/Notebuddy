import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import test from 'node:test'

import { createApp } from '../dist/main.js'
import { createAuth } from '../dist/auth/server.js'
import { loadConfig } from '../dist/config.js'
import { authTestDatabaseUrl, closeAuthPostgresTestDatabase, withAuthPostgres } from './postgres-test-database.mjs'

const pgTest = (name, fn) => withAuthPostgres(test, name, fn)
test.after(async () => { await closeAuthPostgresTestDatabase() })

pgTest('email OTP supports verified signup, passwordless sign-in and password reset', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notebuddy-email-otp-'))
  const probe = createServer()
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  const config = loadConfig({
    GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
    GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
    GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
    GATEWAY_PORT: String(port),
    GATEWAY_AUTH_BASE_URL: `http://127.0.0.1:${port}`,
    ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
    AUTH_EMAIL_FROM: 'noreply@example.test',
  })
  const sent = []
  const runtime = createAuth(config, { sendMail: async (message) => { sent.push(message) } })
  const server = createServer(createApp(config, runtime.auth, runtime.db))
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${port}/api/auth`
  const headers = { origin: 'http://localhost:5173', 'content-type': 'application/json' }
  const post = (route, body) => fetch(`${base}${route}`, { method: 'POST', headers, body: JSON.stringify(body) })
  const email = `otp-${Date.now()}@example.test`
  const password = 'Initial-test-password-25!'
  try {
    const signup = await post('/sign-up/email', { name: 'OTP Learner', email, password })
    const signupText = await signup.text()
    assert.equal(signup.status, 200, signupText)
    assert.match(sent.at(-1)?.subject ?? '', /注册邮箱验证/)
    assert.match(sent.at(-1)?.otp ?? '', /^\d{6}$/)
    assert.doesNotMatch(signupText, new RegExp(sent.at(-1).otp))

    const blockedPasswordLogin = await post('/sign-in/email', { email, password })
    assert.notEqual(blockedPasswordLogin.status, 200)
    const verified = await post('/email-otp/verify-email', { email, otp: sent.at(-1).otp })
    assert.equal(verified.status, 200, await verified.text())

    const signInCode = await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
    assert.equal(signInCode.status, 200, await signInCode.text())
    assert.match(sent.at(-1)?.subject ?? '', /免密登录/)
    assert.match(sent.at(-1)?.otp ?? '', /^\d{6}$/)
    const otpSignin = await post('/sign-in/email-otp', { email, otp: sent.at(-1).otp })
    assert.equal(otpSignin.status, 200, await otpSignin.text())

    const requestReset = await post('/email-otp/request-password-reset', { email })
    assert.equal(requestReset.status, 200, await requestReset.text())
    assert.match(sent.at(-1)?.subject ?? '', /密码重置/)
    const newPassword = 'Replacement-test-password-26!'
    const reset = await post('/email-otp/reset-password', { email, otp: sent.at(-1).otp, password: newPassword })
    assert.equal(reset.status, 200, await reset.text())
    const passwordSignin = await post('/sign-in/email', { email, password: newPassword })
    assert.equal(passwordSignin.status, 200, await passwordSignin.text())
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await runtime.db.end()
    await rm(dir, { recursive: true, force: true })
  }
})
