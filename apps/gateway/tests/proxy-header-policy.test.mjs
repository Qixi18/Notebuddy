import assert from 'node:assert/strict'
import test from 'node:test'

import { sanitizeRequestHeaders } from '../dist/proxy/backend.js'

test('backend proxy forwards only the explicit business header allowlist', () => {
  const forwarded = sanitizeRequestHeaders({
    accept: 'text/event-stream',
    'content-type': 'multipart/form-data; boundary=example',
    range: 'bytes=0-99',
    'if-range': '"asset-v1"',
    'idempotency-key': 'request-1',
    'x-upload-batch-id': 'batch-1',
    authorization: 'Bearer attacker-token',
    cookie: 'session_token=attacker-session',
    origin: 'https://attacker.example',
    'x-forwarded-for': '203.0.113.8',
    'x-expected-user-id': 'attacker-id',
    'x-nb-internal-principal': 'attacker-id',
    'x-arbitrary-client-header': 'must-not-pass',
  })

  assert.deepEqual(forwarded, {
    accept: 'text/event-stream',
    'content-type': 'multipart/form-data; boundary=example',
    range: 'bytes=0-99',
    'if-range': '"asset-v1"',
    'idempotency-key': 'request-1',
    'x-upload-batch-id': 'batch-1',
  })
})
