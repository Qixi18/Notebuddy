import assert from 'node:assert/strict'
import test from 'node:test'

import { loadConfig } from '../dist/config.js'

const base = {
  GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
  GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
}

const shared = {
  ...base,
  GATEWAY_DEPLOYMENT_MODE: 'shared',
  GATEWAY_AUTH_DATABASE_URL: 'postgresql://notebuddy_auth:secret@127.0.0.1:5432/notebuddy_auth',
  GATEWAY_MAIL_FROM: 'noreply@example.test',
  GATEWAY_MAIL_API_KEY: 'test-mail-key',
  GATEWAY_AUTH_BASE_URL: 'https://auth.example.test',
  GATEWAY_ALLOWED_ORIGINS: 'https://app.example.test,app://notebuddy',
}

test('shared deployment rejects SQLite authentication storage', () => {
  assert.throws(() => loadConfig({ ...base, GATEWAY_DEPLOYMENT_MODE: 'shared', GATEWAY_MAIL_FROM: 'noreply@example.test', GATEWAY_MAIL_API_KEY: 'test-mail-key' }), /GATEWAY_AUTH_DATABASE_URL/)
})

test('single-user identity bypass is rejected', () => {
  assert.throws(() => loadConfig({ ...base, GATEWAY_SINGLE_USER: 'true' }), /Better Auth sessions/)
})

test('shared deployment accepts dedicated PostgreSQL authentication storage', () => {
  const config = loadConfig(shared)
  assert.equal(config.authDatabaseUrl?.startsWith('postgresql://'), true)
  assert.equal(config.deploymentMode, 'shared')
  assert.equal(config.host, '0.0.0.0')
})

test('shared deployment rejects missing-Origin write requests being enabled', () => {
  assert.throws(() => loadConfig({ ...shared, GATEWAY_ALLOW_MISSING_ORIGIN: 'true' }), /GATEWAY_ALLOW_MISSING_ORIGIN/)
})

test('shared deployment requires an explicit trusted-origin allowlist', () => {
  const { GATEWAY_ALLOWED_ORIGINS: _origins, ...withoutOrigins } = shared
  assert.throws(() => loadConfig(withoutOrigins), /GATEWAY_ALLOWED_ORIGINS/)
  assert.throws(() => loadConfig({ ...shared, GATEWAY_ALLOWED_ORIGINS: ' , ' }), /GATEWAY_ALLOWED_ORIGINS/)
})

test('shared deployment rejects insecure web origins and authentication base URLs', () => {
  assert.throws(() => loadConfig({ ...shared, GATEWAY_ALLOWED_ORIGINS: 'http://app.example.test' }), /HTTPS or approved desktop protocols/)
  assert.throws(() => loadConfig({ ...shared, GATEWAY_AUTH_BASE_URL: 'http://auth.example.test' }), /HTTPS/)
})

