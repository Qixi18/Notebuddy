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

import type { GatewayConfig } from '../config.js'
import { AUTH_SCHEMA_SQL } from './schema.js'

export function createAuth(config: GatewayConfig) {
  mkdirSync(path.dirname(config.authDbPath), { recursive: true })
  const db = new Database(config.authDbPath)
  db.pragma('journal_mode = WAL')
  db.exec(AUTH_SCHEMA_SQL)

  const auth = betterAuth({
    database: db,
    secret: config.authSecret,
    baseURL: config.authBaseUrl,
    trustedOrigins: config.allowedOrigins,
    emailAndPassword: { enabled: true, autoSignIn: true },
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
