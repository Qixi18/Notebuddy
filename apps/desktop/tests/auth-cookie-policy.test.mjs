import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

// The desktop shell compiles to CommonJS; load the built policy module.
const require = createRequire(import.meta.url)
const {
  CLAIM_AUTHORIZATION_COOKIE,
  isAuthSessionCookie,
  isClaimAuthorizationCookie,
  shouldClearAuthCookie,
} = require('../dist/authCookiePolicy.js')

test('the pending claim authorization survives an account switch', () => {
  assert.equal(CLAIM_AUTHORIZATION_COOKIE, 'nb_claim_authorization')
  assert.equal(isClaimAuthorizationCookie(CLAIM_AUTHORIZATION_COOKIE), true)
  assert.equal(shouldClearAuthCookie(CLAIM_AUTHORIZATION_COOKIE), false)
})

test('better-auth session cookies are cleared', () => {
  const names = [
    'better-auth.session_token',
    'better-auth.session_data',
    '__Secure-better-auth.session_token',
    '__Host-better-auth.session_token',
  ]
  for (const name of names) {
    assert.equal(isAuthSessionCookie(name), true, name)
    assert.equal(shouldClearAuthCookie(name), true, name)
  }
})

test('unrelated cookies on the auth origin are left untouched', () => {
  assert.equal(shouldClearAuthCookie('nb_theme'), false)
  assert.equal(shouldClearAuthCookie(''), false)
  assert.equal(shouldClearAuthCookie('better-auth'), false)
})
