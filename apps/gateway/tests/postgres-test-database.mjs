import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { config as loadDotEnv } from 'dotenv'
import { Pool } from 'pg'

import { assertAuthDatabaseTarget, migrateAuthDatabase } from '../dist/auth/migrate.js'
import { loadConfig } from '../dist/config.js'

const rootEnvPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env')
if (process.env.GATEWAY_AUTH_TEST_DATABASE_URL === undefined) {
  loadDotEnv({ path: rootEnvPath, override: false })
}

export const authTestDatabaseUrl = (process.env.GATEWAY_AUTH_TEST_DATABASE_URL ?? '').trim()

let migrationPromise
let resetPool

export function withAuthPostgres(test, name, fn) {
  return test(name, { skip: !authTestDatabaseUrl }, async (context) => {
    await prepareAuthPostgresTestDatabase()
    await resetAuthPostgresTestDatabase()
    await fn(context)
  })
}

export async function prepareAuthPostgresTestDatabase() {
  if (!authTestDatabaseUrl) return
  const parsed = new URL(authTestDatabaseUrl)
  if (parsed.pathname !== '/notebuddy_auth_test') {
    throw new Error('Gateway tests require the isolated notebuddy_auth_test PostgreSQL database')
  }
  migrationPromise ??= (async () => {
    const config = loadConfig({
      GATEWAY_AUTH_DATABASE_URL: authTestDatabaseUrl,
      GATEWAY_INTERNAL_SECRET: 'gateway-test-internal-secret-value',
      GATEWAY_AUTH_SECRET: 'gateway-test-auth-secret-that-is-long-enough-32',
      ALIBABA_CLOUD_ACCESS_KEY_ID: 'test-access-key-id',
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: 'test-access-key-secret',
      AUTH_EMAIL_FROM: 'noreply@example.test',
      EMAIL_REQUIRED: 'true',
    })
    await migrateAuthDatabase(config)
    resetPool = new Pool({ connectionString: authTestDatabaseUrl, max: 1 })
    const dbCheck = await resetPool.query('SELECT current_database() AS name')
    if (dbCheck.rows[0]?.name !== 'notebuddy_auth_test') {
      throw new Error(`Refusing to run Gateway tests against database "${dbCheck.rows[0]?.name ?? 'unknown'}"`)
    }
    await assertAuthDatabaseTarget(resetPool)
  })()
  await migrationPromise
}

export async function resetAuthPostgresTestDatabase() {
  if (!authTestDatabaseUrl) return
  await prepareAuthPostgresTestDatabase()
  await resetPool.query(`
    TRUNCATE TABLE
      "auth_outbox", "claim_authorizations", "session", "account", "verification", "rateLimit", "user"
    CASCADE
  `)
}

export async function closeAuthPostgresTestDatabase() {
  if (resetPool) {
    await resetPool.end()
    resetPool = undefined
  }
}
