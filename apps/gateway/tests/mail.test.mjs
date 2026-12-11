import assert from 'node:assert/strict'
import test from 'node:test'

import { createAliyunDirectMailSender } from '../dist/auth/mail.js'
import { loadConfig } from '../dist/config.js'

const config = loadConfig({
  GATEWAY_INTERNAL_SECRET: 'test-internal-secret-value',
  GATEWAY_AUTH_SECRET: 'test-auth-secret-value-that-is-at-least-32-chars',
  GATEWAY_AUTH_DATABASE_URL: 'postgresql://test:test@127.0.0.1:5433/notebuddy_auth_test',
  ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
  AUTH_EMAIL_FROM: 'noreply@example.test',
  AUTH_EMAIL_FROM_ALIAS: 'NoteBuddy',
})

test('DirectMail sends a single OTP email with the configured verified sender', async () => {
  let actualRequest
  const send = createAliyunDirectMailSender(config, () => ({
    singleSendMail: async (request) => { actualRequest = request },
  }))

  await send({ to: 'learner@example.test', subject: 'NoteBuddy 注册验证码', action: '注册', otp: '012345' })

  assert.equal(actualRequest.accountName, 'noreply@example.test')
  assert.equal(actualRequest.addressType, 1)
  assert.equal(actualRequest.fromAlias, 'NoteBuddy')
  assert.equal(actualRequest.toAddress, 'learner@example.test')
  assert.match(actualRequest.textBody, /012345/)
  assert.match(actualRequest.htmlBody, /012345/)
  assert.match(actualRequest.textBody, /5 分钟内有效/)
})

test('DirectMail failures are reported without exposing provider details', async (context) => {
  const log = context.mock.method(console, 'error', () => {})
  const send = createAliyunDirectMailSender(config, () => ({
    singleSendMail: async () => { throw new Error('request failed with AccessKeySecret=test-access-key-secret') },
  }))

  await assert.rejects(
    send({ to: 'learner@example.test', subject: 'NoteBuddy OTP', action: '验证', otp: '012345' }),
    (error) => error.message === 'Aliyun DirectMail delivery failed' && !error.message.includes('test-access-key-secret'),
  )
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args),
    [['[gateway] provider_call_failed provider=aliyun-directmail operation=email reason=delivery_failed']])
})
