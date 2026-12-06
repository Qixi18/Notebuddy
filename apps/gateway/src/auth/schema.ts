/**
 * 认证库 DDL（**仅开发用 SQLite**）。
 *
 * ADR-0019 决定 7：认证表由 Gateway 迁移线管理。正式的 PostgreSQL 迁移线尚未落地，
 * 因此开发期用 SQLite 承载认证表；生产必须切换到 PG 并由可复审的迁移管理，
 * 不得把本文件当作生产 schema。
 */

export const AUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS user (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  isAnonymous INTEGER
);
CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  expiresAt INTEGER NOT NULL,
  token TEXT NOT NULL UNIQUE,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  accessToken TEXT,
  refreshToken TEXT,
  idToken TEXT,
  accessTokenExpiresAt INTEGER,
  refreshTokenExpiresAt INTEGER,
  scope TEXT,
  password TEXT,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt INTEGER NOT NULL,
  createdAt INTEGER,
  updatedAt INTEGER
);
CREATE TABLE IF NOT EXISTS rateLimit (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  lastRequest INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_authorizations (
  id TEXT PRIMARY KEY,
  source_user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  source_session_id TEXT NOT NULL,
  target_user_id TEXT REFERENCES user(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'consumed', 'cancelled', 'expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX IF NOT EXISTS claim_authorizations_source_status_idx
  ON claim_authorizations(source_user_id, status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS claim_authorizations_one_pending_per_source_idx
  ON claim_authorizations(source_user_id) WHERE status = 'pending';
CREATE TABLE IF NOT EXISTS auth_outbox (
  id TEXT PRIMARY KEY,
  authorization_id TEXT NOT NULL REFERENCES claim_authorizations(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivering', 'delivered', 'rejected')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  available_at INTEGER NOT NULL,
  lease_until INTEGER,
  delivered_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (authorization_id, event_type)
);
CREATE INDEX IF NOT EXISTS auth_outbox_delivery_idx
  ON auth_outbox(status, available_at, lease_until);
`
