import { loadConfig } from '../config.js'
import { migrateAuthDatabase } from './migrate.js'

try {
  await migrateAuthDatabase(loadConfig())
  console.info('Gateway auth database migrations are current.')
} catch (error) {
  console.error(`Gateway auth migration failed: ${(error as Error).message}`)
  process.exitCode = 1
}
