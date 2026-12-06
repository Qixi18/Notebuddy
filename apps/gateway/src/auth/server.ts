/**
 * Better Auth 实例（ADR-0020）。
 *
 * 关键决策来自 DEV-009 的实测结论：
 * - `disableDeleteAnonymousUser: true`：默认行为是“关联即删除匿名用户”，
 *   与规划 §5.2「取消/稍后认领保留源」冲突，删除时机必须由我们的状态机决定。
 * - `trustedOrigins` 必须包含桌面来源 `app://notebuddy`，否则桌面端认证请求 403。
 */

import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { betterAuth } from 'better-auth'
import { anonymous } from 'better-auth/plugins'
import Database from 'better-sqlite3'
import { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import { AUTH_SCHEMA_SQL } from './schema.js'
import { sendAuthMail } from './mail.js'

export function createAuth(config: GatewayConfig) {
  const db = config.authDatabaseUrl
    ? new Pool({ connectionString: config.authDatabaseUrl, max: 10, idleTimeoutMillis: 30_000 })
    : (() => {
        mkdirSync(path.dirname(config.authDbPath), { recursive: true })
        const sqlite = new Database(config.authDbPath)
        sqlite.pragma('journal_mode = WAL')
        sqlite.exec(AUTH_SCHEMA_SQL)
        return sqlite
      })()

  const auth = betterAuth({
    database: db,
    secret: config.authSecret,
    baseURL: config.authBaseUrl,
    trustedOrigins: config.allowedOrigins,
    advanced: {
      useSecureCookies: true,
      defaultCookieAttributes: { sameSite: 'none' },
    },
    // 账户删除必须先经过业务侧注销/资源清理账本，禁止直接删除认证用户。
    user: {
      deleteUser: { enabled: false },
      changeEmail: {
        enabled: true,
        sendChangeEmailConfirmation: async ({ user, url }) => {
          await sendAuthMail(config, {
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
      enabled: config.deploymentMode === 'shared',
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
        '/reset-password': { window: 3600, max: 5 },
        '/change-password': { window: 3600, max: 5 },
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      sendVerificationEmail: async ({ user, url }) => {
        await sendAuthMail(config, { to: user.email, subject: '验证你的 NoteBuddy 邮箱', url, action: '验证邮箱' })
      },
    },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        await sendAuthMail(config, { to: user.email, subject: '重置你的 NoteBuddy 密码', url, action: '重置密码' })
      },
    },
    plugins: [
      anonymous({
        // 保留源身份：何时删除由认领/注销状态机决定（ADR-0020 追加决定 8）。
        disableDeleteAnonymousUser: true,
      }),
    ],
  })

  return { auth, db }
}

/** 由工厂推断，避免手写泛型导致的 `Auth<BetterAuthOptions>` 不兼容。 */
export type AuthRuntime = ReturnType<typeof createAuth>
export type Auth = AuthRuntime['auth']
