/** Better Auth instance and local/shared auth database wiring. */

import { betterAuth } from 'better-auth'
import { anonymous, emailOTP } from 'better-auth/plugins'
import { Pool } from 'pg'

import type { GatewayConfig } from '../config.js'
import { createAuthMailSender, type AuthMailMessage, type AuthMailSender } from './mail.js'

const RECIPIENT_OTP_WINDOW_MS = 10 * 60 * 1000
const RECIPIENT_OTP_MAX_PER_WINDOW = 6
const RATE_LIMIT_RETENTION_MS = 2 * 60 * 60 * 1000
const RATE_LIMIT_PRUNE_INTERVAL_MS = 10_000
const RATE_LIMIT_PRUNE_BATCH = 1000

export function createRecipientOtpLimiter(
  windowMs = RECIPIENT_OTP_WINDOW_MS,
  maxPerWindow = RECIPIENT_OTP_MAX_PER_WINDOW,
) {
  const buckets = new Map<string, number[]>()
  return (email: string, now = Date.now()): boolean => {
    const key = email.trim().toLowerCase()
    const cutoff = now - windowMs
    const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff)
    if (recent.length >= maxPerWindow) {
      buckets.set(key, recent)
      return false
    }
    recent.push(now)
    buckets.set(key, recent)
    // Bound memory growth for long-running processes.
    if (buckets.size > 10_000) {
      for (const [k, timestamps] of buckets) {
        if (timestamps.every((ts) => ts <= cutoff)) buckets.delete(k)
      }
    }
    return true
  }
}

export async function consumePostgresRateLimit(
  db: Pick<Pool, 'query'>,
  key: string,
  windowMs: number,
  max: number,
  now = Date.now(),
): Promise<{ allowed: boolean; retryAfter: number | null }> {
  const result = await db.query(
    `INSERT INTO "rateLimit" AS bucket ("key", "count", "lastRequest")
     VALUES ($1, 1, $2)
     ON CONFLICT ("key") DO UPDATE SET
       "count" = CASE
         WHEN $2 - bucket."lastRequest" >= $3 THEN 1
         ELSE bucket."count" + 1
       END,
       "lastRequest" = GREATEST(bucket."lastRequest", $2)
     WHERE $2 - bucket."lastRequest" >= $3 OR bucket."count" < $4
     RETURNING 1`,
    [key, now, windowMs, max],
  )
  if (result.rows.length) return { allowed: true, retryAfter: null }
  const state = await db.query<{ lastRequest: string }>(
    'SELECT "lastRequest" FROM "rateLimit" WHERE "key" = $1', [key],
  )
  const lastRequest = Number(state.rows[0]?.lastRequest ?? now - windowMs)
  const retryAfter = Math.max(1, Math.ceil((lastRequest + windowMs - now) / 1000))
  return { allowed: false, retryAfter }
}

export async function consumePostgresSlidingRateLimit(
  db: Pick<Pool, 'query'>,
  key: string,
  windowMs: number,
  max: number,
  now = Date.now(),
): Promise<boolean> {
  // Retain the prior bucket's active count until it naturally expires after upgrade.
  const recentHits = `
    SELECT hit FROM unnest(COALESCE(bucket."requestTimes",
      array_fill(bucket."lastRequest", ARRAY[LEAST(bucket."count", $4)]))) AS hit
    WHERE hit > $2::bigint - $3::bigint`
  const result = await db.query(
    `INSERT INTO "rateLimit" AS bucket ("key", "count", "lastRequest", "requestTimes")
     VALUES ($1, 1, $2, ARRAY[$2]::bigint[])
     ON CONFLICT ("key") DO UPDATE SET
       ("requestTimes", "count", "lastRequest") = (
         SELECT array_append(hits, $2), cardinality(hits) + 1, GREATEST(bucket."lastRequest", $2)
         FROM (SELECT ARRAY(${recentHits}) AS hits) AS recent
       )
     WHERE (SELECT count(*) FROM (${recentHits}) AS recent) < $4
     RETURNING 1`,
    [key, now, windowMs, max],
  )
  return result.rows.length > 0
}

export async function prunePostgresRateLimits(db: Pick<Pool, 'query'>, now = Date.now()): Promise<number> {
  const result = await db.query(
    `WITH expired AS (
       SELECT "key" FROM "rateLimit" WHERE "lastRequest" < $1
       ORDER BY "lastRequest" LIMIT $2 FOR UPDATE SKIP LOCKED
     )
     DELETE FROM "rateLimit" AS bucket USING expired WHERE bucket."key" = expired."key"`,
    [now - RATE_LIMIT_RETENTION_MS, RATE_LIMIT_PRUNE_BATCH],
  )
  return result.rowCount ?? 0
}

export function startRateLimitPruning(db: Pick<Pool, 'query'>): void {
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    void prunePostgresRateLimits(db).catch((error: unknown) => {
      console.error('[gateway] expired rate limits could not be pruned:', error instanceof Error ? error.name : 'unknown error')
    }).finally(() => {
      running = false
    })
  }, RATE_LIMIT_PRUNE_INTERVAL_MS)
  timer.unref()
}

export function createPostgresRateLimitStorage(db: Pick<Pool, 'query'>) {
  return {
    consume: async (key: string, rule: { window: number; max: number }) =>
      consumePostgresRateLimit(db, `ba:${key}`, rule.window * 1000, rule.max),
  }
}

export function createMemoryRateLimitStorage() {
  const store = new Map<string, { count: number; lastRequest: number }>()
  return {
    consume: async (key: string, rule: { window: number; max: number }) => {
      const now = Date.now()
      const windowMs = rule.window * 1000
      const entry = store.get(key)
      if (!entry || now - entry.lastRequest >= windowMs) {
        store.set(key, { count: 1, lastRequest: now })
        return { allowed: true, retryAfter: null }
      }
      if (entry.count >= rule.max) {
        const retryAfter = Math.max(1, Math.ceil((entry.lastRequest + windowMs - now) / 1000))
        return { allowed: false, retryAfter }
      }
      entry.count += 1
      return { allowed: true, retryAfter: null }
    },
  }
}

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
      ipAddress: {
        ipAddressHeaders: ['x-nb-client-ip'],
      },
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
      customStorage: createPostgresRateLimitStorage(db),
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
          try {
            await sendMail(message)
          } catch (error) {
            console.error('[gateway] OTP mail delivery failed:', type, error instanceof Error ? error.name : 'unknown error')
            if (type === 'sign-in' || type === 'forget-password') {
              // Keep outward responses uniform so provider errors cannot distinguish existing emails.
              return
            }
            throw error
          }
        },
      }),
    ],
  })

  return { auth, db }
}

export type AuthRuntime = ReturnType<typeof createAuth>
export type Auth = AuthRuntime['auth']
