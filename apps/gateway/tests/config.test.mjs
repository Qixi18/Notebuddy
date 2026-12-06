import assert from 'node:assert/strict'
import test from 'node:test'

import { loadConfig } from '../dist/config.js'

const base = {
  GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
  GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
}

test('shared deployment rejects SQLite authentication storage', () => {
  assert.throws(() => loadConfig({ ...base, GATEWAY_DEPLOYMENT_MODE: 'shared', GATEWAY_MAIL_FROM: 'noreply@example.test', GATEWAY_MAIL_API_KEY: 'test-mail-key' }), /GATEWAY_AUTH_DATABASE_URL/)
})

test('single-user identity bypass is rejected', () => {
  assert.throws(() => loadConfig({ ...base, GATEWAY_SINGLE_USER: 'true' }), /Better Auth sessions/)
})

test('shared deployment accepts dedicated PostgreSQL authentication storage', () => {
  const config = loadConfig({
    ...base,
    GATEWAY_DEPLOYMENT_MODE: 'shared',
    GATEWAY_AUTH_DATABASE_URL: 'postgresql://notebuddy_auth:secret@127.0.0.1:5432/notebuddy_auth',
    GATEWAY_MAIL_FROM: 'noreply@example.test',
    GATEWAY_MAIL_API_KEY: 'test-mail-key',
  })
  assert.equal(config.authDatabaseUrl?.startsWith('postgresql://'), true)
  assert.equal(config.deploymentMode, 'shared')
  assert.equal(config.host, '0.0.0.0')
})

