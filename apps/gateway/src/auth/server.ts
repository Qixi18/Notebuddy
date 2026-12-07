/** Better Auth instance and local/shared auth database wiring. */

import { betterAuth } from 'better-auth'
import { anonymous, emailOTP } from 'better-auth/plugins'
import { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import { createAuthMailSender, type AuthMailMessage, type AuthMailSender } from './mail.js'

export function createAuth(config: GatewayConfig, dependencies: { sendMail?: AuthMailSender } = {}) {
  const db = new Pool({ connectionString: config.authDatabaseUrl, max: 10, idleTimeoutMillis: 30_000 })

  const sendMail = dependencies.sendMail ?? createAuthMailSender(config)
  const auth = betterAuth({
    database: db,
    secret: config.authSecret,
    baseURL: config.authBaseUrl,
    trustedOrigins: config.allowedOrigins,
    disabledPaths: ['/send-verification-email', '/request-password-reset', '/reset-password/:token', '/reset-password'],
    advanced: {
      useSecureCookies: true,
      defaultCookieAttributes: { sameSite: 'none' },
    },
    user: {
      deleteUser: { enabled: false },
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: async ({ user, url }) => {
          await sendMail({
            to: user.email,
            subject: '确认更改 NoteBuddy 邮箱',
            url,
            action: '确认邮箱变更',
          })
        },
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: true,
      storage: config.deploymentMode === 'shared' ? 'database' : 'memory',
      window: 60,
      max: 30,
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-up/email': { window: 3600, max: 5 },
        '/sign-in/anonymous': { window: 3600, max: 10 },
        '/send-verification-email': { window: 3600, max: 5 },
        '/change-email': { window: 3600, max: 5 },
        '/request-password-reset': { window: 3600, max: 5 },
        '/reset-password': { window: 60, max: 5 },
        '/change-password': { window: 60, max: 5 },
        '/email-otp/send-verification-otp': { window: 60, max: 3 },
        '/email-otp/verify-email': { window: 60, max: 5 },
        '/sign-in/email-otp': { window: 60, max: 5 },
        '/email-otp/request-password-reset': { window: 60, max: 3 },
        '/email-otp/reset-password': { window: 60, max: 5 },
      },
    },
    emailVerification: {
      sendOnSignUp: false,
      sendOnSignIn: false,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) => {
        await sendMail({ to: user.email, subject: '验证你的 NoteBuddy 邮箱', url, action: '验证邮箱' })
      },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
    },
    plugins: [
      anonymous({
        // Keep the source identity until the account-claim lifecycle explicitly retires it.
        disableDeleteAnonymousUser: true,
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: 'hashed',
        resendStrategy: 'rotate',
        sendVerificationOnSignUp: true,
        disableSignUp: true,
        rateLimit: { window: 60, max: 3 },
        sendVerificationOTP: async ({ email, otp, type }) => {
          const actions: Record<typeof type, string> = {
            'email-verification': '注册邮箱验证',
            'sign-in': '免密登录',
            'forget-password': '密码重置',
            'change-email': '邮箱变更',
          }
          const action = actions[type]
          const message: AuthMailMessage = {
            to: email,
            subject: `NoteBuddy ${action}验证码`,
            action,
            otp,
          }
          await sendMail(message)
        },
      }),
    ],
  })

  return { auth, db }
}

export type AuthRuntime = ReturnType<typeof createAuth>
export type Auth = AuthRuntime['auth']
