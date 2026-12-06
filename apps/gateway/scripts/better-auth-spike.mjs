/**
 * Better Auth 语义实测（第一阶段 Spike，better-auth 锁定版本）。
 *
 * 回答规划中的未决问题，并记录与本项目来源相关的行为：
 *   1. 匿名登录产生的身份形态（email 占位域、isAnonymous）；
 *   2. Origin/CSRF 策略：未信任来源是否被拒，`app://notebuddy` 需如何配置；
 *   3. 匿名会话下注册正式账户时 `onLinkAccount` 是否触发、参数形态；
 *   4. 关联后匿名身份是否被自动删除、旧匿名会话是否失效；
 *   5. 会话查询与撤销。
 *
 * 运行：node scripts/better-auth-spike.mjs
 * 副作用：仅内存数据库；不写文件、不联网。
 */

import { readFileSync } from 'node:fs'

import Database from 'better-sqlite3'
import { betterAuth } from 'better-auth'
import { anonymous } from 'better-auth/plugins'

const BASE_URL = 'http://127.0.0.1:9999'
const DESKTOP_ORIGIN = 'app://notebuddy'

const DDL = `
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0, image TEXT,
  createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, isAnonymous INTEGER
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL,
  ipAddress TEXT, userAgent TEXT, userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY, accountId TEXT NOT NULL, providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  accessToken TEXT, refreshToken TEXT, idToken TEXT,
  accessTokenExpiresAt INTEGER, refreshTokenExpiresAt INTEGER,
  scope TEXT, password TEXT, createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY, identifier TEXT NOT NULL, value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL, createdAt INTEGER, updatedAt INTEGER
);
`

const db = new Database(':memory:')
db.exec(DDL)

const linkEvents = []

const auth = betterAuth({
  database: db,
  secret: 'spike-secret-0123456789-abcdefghij',
  baseURL: BASE_URL,
  emailAndPassword: { enabled: true, autoSignIn: true },
  trustedOrigins: [BASE_URL, DESKTOP_ORIGIN],
  plugins: [
    anonymous({
      onLinkAccount: async ({ anonymousUser, newUser }) => {
        linkEvents.push({
          anonymousUserId: anonymousUser?.user?.id ?? anonymousUser?.id ?? null,
          newUserId: newUser?.user?.id ?? newUser?.id ?? null,
        })
      },
    }),
  ],
})

function call(path, { method = 'GET', body, cookie, origin = BASE_URL } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (origin !== null) headers.origin = origin
  if (cookie) headers.cookie = cookie
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
  )
}

const cookiesOf = (response) =>
  (response.headers.getSetCookie?.() ?? []).map((item) => item.split(';')[0]).join('; ')

const report = {
  version: JSON.parse(
    readFileSync(new URL('../node_modules/better-auth/package.json', import.meta.url), 'utf8'),
  ).version,
  trustedOrigins: [BASE_URL, DESKTOP_ORIGIN],
}

// A. Origin 策略
for (const [label, origin] of [
  ['untrustedOrigin', 'https://evil.example'],
  ['noOrigin', null],
  ['desktopOrigin', DESKTOP_ORIGIN],
]) {
  const res = await call('/sign-in/anonymous', { method: 'POST', body: {}, origin })
  report[label] = { status: res.status, body: await res.json() }
}

// B. 匿名登录（桌面来源）
const anon = await call('/sign-in/anonymous', { method: 'POST', body: {}, origin: DESKTOP_ORIGIN })
const anonBody = await anon.json()
const anonCookie = cookiesOf(anon)
const anonUserId = anonBody?.user?.id ?? null
report.anonymous = {
  status: anon.status,
  userId: anonUserId,
  email: anonBody?.user?.email ?? null,
  isAnonymous: anonBody?.user?.isAnonymous ?? null,
  hasSessionCookie: anonCookie.length > 0,
}

// C. 匿名会话下注册正式账户
const signUp = await call('/sign-up/email', {
  method: 'POST',
  cookie: anonCookie,
  origin: DESKTOP_ORIGIN,
  body: { name: 'Spike User', email: 'spike@example.com', password: 'Passw0rd!2345' },
})
const signUpBody = await signUp.json()
const userCookie = cookiesOf(signUp)
report.link = {
  signUpStatus: signUp.status,
  newUserId: signUpBody?.user?.id ?? null,
  newEmail: signUpBody?.user?.email ?? null,
  onLinkAccountFired: linkEvents.length > 0,
  linkEvents,
}

// D. 关联后匿名身份是否还在
report.userRows = db.prepare('SELECT id, email, isAnonymous FROM user ORDER BY createdAt').all()
report.anonymousRowStillPresent = db
  .prepare('SELECT id, email, isAnonymous FROM user WHERE id = ?')
  .get(anonUserId ?? '')
report.sessionRows = db.prepare('SELECT userId, count(*) AS n FROM session GROUP BY userId').all()

// E. 旧匿名会话是否仍有效
const oldSession = await call('/get-session', { cookie: anonCookie, origin: DESKTOP_ORIGIN })
report.oldAnonymousSession = { status: oldSession.status, body: await oldSession.json() }

// F. 新会话 → 撤销
const session = await call('/get-session', { cookie: userCookie, origin: DESKTOP_ORIGIN })
const sessionBody = await session.json()
report.newSession = {
  status: session.status,
  userId: sessionBody?.user?.id ?? null,
  email: sessionBody?.user?.email ?? null,
}
const signOut = await call('/sign-out', { method: 'POST', cookie: userCookie, origin: DESKTOP_ORIGIN, body: {} })
const afterSignOut = await call('/get-session', { cookie: userCookie, origin: DESKTOP_ORIGIN })
report.signOut = {
  status: signOut.status,
  sessionAfterSignOut: await afterSignOut.json(),
  sessionsInDb: db.prepare('SELECT count(*) AS n FROM session').get(),
}

// G. 显式删除匿名身份
const del = await call('/delete-anonymous-user', { method: 'POST', cookie: anonCookie, origin: DESKTOP_ORIGIN, body: {} })
report.deleteAnonymousUser = { status: del.status, body: await del.text() }
report.userRowsAfterDelete = db.prepare('SELECT id, email, isAnonymous FROM user ORDER BY createdAt').all()

console.log(JSON.stringify(report, null, 2))
