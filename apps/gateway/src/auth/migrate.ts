import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Pool, type PoolClient } from 'pg'

import type { GatewayConfig } from '../config.js'

const MIGRATIONS = [
  '0001_auth_baseline',
  '0002_database_rate_limits',
  '0003_account_claim_outbox',
  '0004_rate_limit_windows',
] as const
const MIGRATION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations')
const LATEST_MIGRATION = MIGRATIONS.at(-1)!
const BUSINESS_SENTINEL_TABLES = ['alembic_version', 'courses', 'notebooks', 'user_principals'] as const

export async function assertAuthDatabaseTarget(querier: Pick<Pool | PoolClient, 'query'>): Promise<void> {
  const result = await querier.query<{ table_schema: string; table_name: string }>(
    `SELECT namespace.nspname AS table_schema, relation.relname AS table_name
     FROM pg_catalog.pg_class AS relation
     JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
     WHERE namespace.nspname NOT IN ('pg_catalog', 'information_schema')
       AND relation.relkind IN ('r', 'p', 'f')
       AND relation.relname = ANY($1::text[])`,
    [BUSINESS_SENTINEL_TABLES],
  )
  if (result.rows.length > 0) {
    const found = result.rows
      .map((row) => `${row.table_schema}.${row.table_name}`)
      .sort()
      .join(', ')
    throw new Error(`Refusing to access NoteBuddy business database as auth database (found: ${found})`)
  }
}

export async function checkAuthDatabase(config: GatewayConfig): Promise<void> {
  const pool = new Pool({ connectionString: config.authDatabaseUrl, max: 1 })
  try {
    await assertAuthDatabaseTarget(pool)
    const result = await pool.query<{ version: string }>('SELECT version FROM notebuddy_auth_schema')
    const applied = new Set(result.rows.map((row) => row.version))
    if (applied.size !== MIGRATIONS.length || MIGRATIONS.some((version) => !applied.has(version))) {
      throw new Error(`Auth database migration mismatch; expected ${LATEST_MIGRATION}`)
    }
  } catch (error) {
    if (
      error instanceof Error
      && (
        error.message.startsWith('Auth database migration mismatch')
        || error.message.startsWith('Refusing to access NoteBuddy business database')
      )
    ) {
      throw error
    }
    throw new Error('Auth database schema is unavailable; run the explicit auth migration command before startup')
  } finally {
    await pool.end()
  }
}

export async function migrateAuthDatabase(config: GatewayConfig): Promise<void> {
  const pool = new Pool({ connectionString: config.authDatabaseUrl, max: 1 })
  const client = await pool.connect()
  try {
    await assertAuthDatabaseTarget(client)
    await client.query('SELECT pg_advisory_lock($1)', [72026012001])
    await assertAuthDatabaseTarget(client)
    await client.query('BEGIN')
    await client.query('CREATE TABLE IF NOT EXISTS notebuddy_auth_schema (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    const current = await client.query<{ version: string }>('SELECT version FROM notebuddy_auth_schema')
    await client.query('COMMIT')
    const applied = new Set(current.rows.map((row) => row.version))
    if ([...applied].some((version) => !MIGRATIONS.includes(version as (typeof MIGRATIONS)[number]))) {
      throw new Error('Unsupported auth database migration history')
    }
    for (const version of MIGRATIONS) {
      if (applied.has(version)) continue
      const ddl = await readFile(path.join(MIGRATION_DIR, `${version}.sql`), 'utf8')
      await client.query('BEGIN')
      try {
        await client.query(ddl)
        await client.query('INSERT INTO notebuddy_auth_schema(version) VALUES ($1)', [version])
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      }
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [72026012001]).catch(() => undefined)
    client.release()
    await pool.end()
  }
}
