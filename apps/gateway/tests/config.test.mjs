import assert from 'node:assert/strict'
import test from 'node:test'

import { loadConfig } from '../dist/config.js'

const base = {
  GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
  GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
  GATEWAY_AUTH_DATABASE_URL: 'postgresql://notebuddy_auth:secret@127.0.0.1:5432/notebuddy_auth',
  ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
  AUTH_EMAIL_FROM: 'noreply@example.test',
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

test('local deployment requires PostgreSQL authentication storage', () => {
  const { GATEWAY_AUTH_DATABASE_URL: _authDb, ...withoutAuthDatabase } = base
  assert.throws(() => loadConfig(withoutAuthDatabase), /GATEWAY_AUTH_DATABASE_URL/)
  assert.throws(() => loadConfig({ ...base, GATEWAY_AUTH_DATABASE_URL: 'sqlite:///.runtime/auth.sqlite3' }), /PostgreSQL/)
})

test('all deployments reject SQLite authentication storage', () => {
  assert.throws(() => loadConfig({ ...base, GATEWAY_AUTH_DATABASE_URL: 'sqlite:///.runtime/auth.sqlite3' }), /PostgreSQL/)
})

test('backend signing requires an absolute service URL without credentials or a query', () => {
  for (const backendUrl of ['backend:18000', 'https://user@example.test', 'https://example.test?', 'https://example.test?x=1', 'https://example.test#anchor']) {
    assert.throws(() => loadConfig({ ...base, NOTEBOOK_BACKEND_URL: backendUrl }), /NOTEBOOK_BACKEND_URL/)
  }
  assert.equal(loadConfig({ ...base, NOTEBOOK_BACKEND_URL: ' https://example.test/backend/ ' }).backendUrl,
    'https://example.test/backend')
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

test('email configuration requires real Aliyun DirectMail credentials by default', () => {
  const { ALIBABA_CLOUD_ACCESS_KEY_ID: _id, ALIBABA_CLOUD_ACCESS_KEY_SECRET: _secret, AUTH_EMAIL_FROM: _from, ...withoutMail } = base
  assert.throws(() => loadConfig(withoutMail), /ALIBABA_CLOUD_ACCESS_KEY_ID/)
  const config = loadConfig({
    ...base,
  })
  assert.equal(config.mailProvider, 'aliyun-directmail')
  assert.equal(config.mailFrom, 'noreply@example.test')
  assert.equal(config.emailRequired, true)
})

test('shared deployment rejects explicitly optional email delivery', () => {
  assert.throws(() => loadConfig({
    ...shared,
    EMAIL_REQUIRED: 'false',
    ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
    AUTH_EMAIL_FROM: 'noreply@example.test',
  }), /EMAIL_REQUIRED/)
})
