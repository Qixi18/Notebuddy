import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { createApp } from '../dist/main.js'

// Exercise the Express stack without a listening port or real session cookies.
function request(route, failure, expected = 'alice') {
  const origin = 'http://localhost:5173'
  const auth = { api: {
    getSession: async () => ({ session: { id: 'now' }, user: { id: 'alice' } }),
    listSessions: async () => { throw failure },
  } }
  const app = createApp({ allowedOrigins: [origin] }, auth)
  const req = new IncomingMessage(new Socket())
  req.url = '/api/auth/' + route
  req.method = route === 'list-sessions' ? 'GET' : 'POST'
  req.headers = { origin, 'x-expected-user-id': expected }
  if (req.method === 'POST') {
    const body = Buffer.from(JSON.stringify({ sessionId: 'other' }))
    req.headers['content-type'] = 'application/json'
    req.headers['content-length'] = String(body.length)
    req.push(body)
  }
  req.push(null)
  const res = new ServerResponse(req)
  return new Promise((resolve, reject) => {
    res.end = data => resolve({ status: res.statusCode, body: JSON.parse(String(data)), cache: res.getHeader('cache-control') })
    app(req, res, reject)
  })
}

for (const route of ['list-sessions', 'revoke-session']) {
  test(route + ' classifies auth errors without exposing upstream details', async () => {
    for (const [statusCode, code, status, detail] of [
      [401, 'UNAUTHORIZED', 401, 'session unavailable'],
      [403, 'SESSION_NOT_FRESH', 403, { code: 'SESSION_NOT_FRESH', message: '为了保护账户安全，请重新登录后管理登录设备。' }],
      [403, 'DENIED', 403, 'access denied'],
      [500, 'SESSION_NOT_FRESH', 503, 'authentication unavailable'],
    ]) {
      const response = await request(route, { statusCode, body: { code, message: 'private details' } })
      assert.deepEqual(response, { status, body: { detail }, cache: 'no-store' })
    }
  })
}

test('list-sessions denies mismatched expected identity before listing devices', async () => {
  const response = await request('list-sessions', new Error('must not list'), 'bob')
  assert.equal(response.status, 409)
  assert.equal(response.body.detail.code, 'ACCOUNT_CHANGED')
})
