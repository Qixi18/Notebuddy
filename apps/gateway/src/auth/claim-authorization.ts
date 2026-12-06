import { randomUUID } from 'node:crypto'

import Database from 'better-sqlite3'
import { Pool } from 'pg'

export type AuthDatabase = Database.Database | Pool

export class ClaimAuthorizationError extends Error {
  constructor(readonly statusCode: number, message: string) {
    super(message)
    this.name = 'ClaimAuthorizationError'
  }
}

export interface ClaimAuthorization {
  id: string
  expiresAt: Date
}

export interface ClaimPreviewAuthorization {
  sourceUserId: string
}

export interface TrustedClaimPreview {
  sourceVersion: number
  targetVersion: number
  requestHash: string
  manifestVersion: number
  manifestHash: string
}

export interface ClaimOutboxEvent {
  id: string
  authorizationId: string
  payload: Record<string, string | number>
  status: 'pending' | 'delivering' | 'delivered' | 'rejected'
}

const AUTHORIZATION_TTL_MS = 24 * 60 * 60 * 1000

export async function createClaimAuthorization(
  db: AuthDatabase,
  sourceUserId: string,
  sourceSessionId: string,
  now: Date = new Date(),
): Promise<ClaimAuthorization> {
  return db instanceof Pool
    ? createPostgresAuthorization(db, sourceUserId, sourceSessionId, now)
    : createSqliteAuthorization(db, sourceUserId, sourceSessionId, now)
}

/** Resolve a still-live anonymous authorization for a verified target session. */
export async function getClaimPreviewAuthorization(
  db: AuthDatabase,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  now: Date = new Date(),
): Promise<ClaimPreviewAuthorization> {
  return db instanceof Pool
    ? getPostgresPreviewAuthorization(db, authorizationId, targetUserId, targetSessionId, now)
    : getSqlitePreviewAuthorization(db, authorizationId, targetUserId, targetSessionId, now)
}

export async function confirmClaimAuthorization(
  db: AuthDatabase,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  preview: TrustedClaimPreview,
  now: Date = new Date(),
): Promise<ClaimOutboxEvent> {
  if (
    preview.sourceVersion <= 0 || preview.targetVersion <= 0 || preview.manifestVersion <= 0
    || !/^[0-9a-f]{64}$/.test(preview.requestHash)
    || !/^[0-9a-f]{64}$/.test(preview.manifestHash)
  ) {
    throw new ClaimAuthorizationError(422, 'claim preview is invalid')
  }
  return db instanceof Pool
    ? confirmPostgresAuthorization(db, authorizationId, targetUserId, targetSessionId, preview, now)
    : confirmSqliteAuthorization(db, authorizationId, targetUserId, targetSessionId, preview, now)
}

function confirmSqliteAuthorization(
  db: Database.Database,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  preview: TrustedClaimPreview,
  now: Date,
): ClaimOutboxEvent {
  const nowMs = now.getTime()
  const transaction = db.transaction(() => {
    const target = db.prepare(`
      SELECT u.isAnonymous AS is_anonymous, u.emailVerified AS email_verified,
             s.expiresAt AS session_expires_at
      FROM user u JOIN session s ON s.userId = u.id
      WHERE u.id = ? AND s.id = ?
    `).get(targetUserId, targetSessionId) as {
      is_anonymous: number | null
      email_verified: number
      session_expires_at: string
    } | undefined
    if (!target || !Number.isFinite(Date.parse(target.session_expires_at))
        || Date.parse(target.session_expires_at) <= nowMs) {
      throw new ClaimAuthorizationError(401, 'claim target session is no longer valid')
    }
    if (target.is_anonymous === 1 || target.email_verified !== 1) {
      throw new ClaimAuthorizationError(403, 'claim target must be a verified registered account')
    }

    const authorization = db.prepare(`
      SELECT id, source_user_id, source_session_id, target_user_id, status, expires_at
      FROM claim_authorizations WHERE id = ?
    `).get(authorizationId) as {
      id: string
      source_user_id: string
      source_session_id: string
      target_user_id: string | null
      status: string
      expires_at: number
    } | undefined
    if (!authorization) throw new ClaimAuthorizationError(404, 'claim authorization not found')
    if (authorization.status === 'consumed') {
      if (authorization.target_user_id !== targetUserId) {
        throw new ClaimAuthorizationError(409, 'claim authorization is bound to another target')
      }
      const prior = db.prepare(`
        SELECT id, authorization_id, event_type, payload, status
        FROM auth_outbox WHERE authorization_id = ? AND event_type = 'account_claim_authorized'
      `).get(authorizationId) as {
        id: string
        authorization_id: string
        event_type: string
        payload: string
        status: ClaimOutboxEvent['status']
      } | undefined
      if (!prior) throw new ClaimAuthorizationError(500, 'consumed authorization has no outbox event')
      const priorPayload = JSON.parse(prior.payload) as Record<string, string | number>
      if (
        priorPayload.request_hash !== preview.requestHash
        || priorPayload.manifest_hash !== preview.manifestHash
        || priorPayload.manifest_version !== preview.manifestVersion
        || priorPayload.source_version !== preview.sourceVersion
        || priorPayload.target_version !== preview.targetVersion
      ) {
        throw new ClaimAuthorizationError(409, 'claim authorization was confirmed with a different preview')
      }
      return { id: prior.id, authorizationId, payload: priorPayload, status: prior.status }
    }
    if (authorization.status !== 'pending' || authorization.expires_at <= nowMs) {
      throw new ClaimAuthorizationError(409, 'claim authorization is expired or already used')
    }

    const source = db.prepare(`
      SELECT u.isAnonymous AS is_anonymous, s.expiresAt AS session_expires_at
      FROM user u JOIN session s ON s.userId = u.id
      WHERE u.id = ? AND s.id = ?
    `).get(authorization.source_user_id, authorization.source_session_id) as {
      is_anonymous: number | null
      session_expires_at: string
    } | undefined
    if (
      !source || source.is_anonymous !== 1
      || !Number.isFinite(Date.parse(source.session_expires_at))
      || Date.parse(source.session_expires_at) <= nowMs
    ) {
      throw new ClaimAuthorizationError(409, 'claim source session is no longer valid')
    }
    if (authorization.source_user_id === targetUserId) {
      throw new ClaimAuthorizationError(409, 'claim source and target must differ')
    }

    const eventId = randomUUID()
    const payload = {
      event_id: eventId,
      authorization_id: authorizationId,
      source_owner_id: authorization.source_user_id,
      target_owner_id: targetUserId,
      source_version: preview.sourceVersion,
      target_version: preview.targetVersion,
      idempotency_key: `claim:${authorizationId}`,
      request_hash: preview.requestHash,
      manifest_version: preview.manifestVersion,
      manifest_hash: preview.manifestHash,
    }
    db.prepare(`
      UPDATE claim_authorizations SET status = 'consumed', target_user_id = ?, consumed_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(targetUserId, nowMs, authorizationId)
    db.prepare(`
      INSERT INTO auth_outbox (
        id, authorization_id, event_type, payload, status, available_at, created_at, updated_at
      ) VALUES (?, ?, 'account_claim_authorized', ?, 'pending', ?, ?, ?)
    `).run(eventId, authorizationId, JSON.stringify(payload), nowMs, nowMs, nowMs)
    return { id: eventId, authorizationId, payload, status: 'pending' as const }
  })

  return transaction.immediate()
}

async function confirmPostgresAuthorization(
  pool: Pool,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  preview: TrustedClaimPreview,
  now: Date,
): Promise<ClaimOutboxEvent> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const targetResult = await client.query<{
      is_anonymous: boolean | null
      email_verified: boolean
      session_expires_at: Date
    }>(`
      SELECT u."isAnonymous" AS is_anonymous, u."emailVerified" AS email_verified,
             s."expiresAt" AS session_expires_at
      FROM "user" u JOIN "session" s ON s."userId" = u.id
      WHERE u.id = $1 AND s.id = $2
      FOR UPDATE OF u, s
    `, [targetUserId, targetSessionId])
    const target = targetResult.rows[0]
    if (!target || target.session_expires_at.getTime() <= now.getTime()) {
      throw new ClaimAuthorizationError(401, 'claim target session is no longer valid')
    }
    if (target.is_anonymous === true || target.email_verified !== true) {
      throw new ClaimAuthorizationError(403, 'claim target must be a verified registered account')
    }

    const authorizationResult = await client.query<{
      id: string
      source_user_id: string
      source_session_id: string
      target_user_id: string | null
      status: string
      expires_at: Date
    }>(`
      SELECT "id", "source_user_id", "source_session_id", "target_user_id", "status", "expires_at"
      FROM "claim_authorizations" WHERE "id" = $1 FOR UPDATE
    `, [authorizationId])
    const authorization = authorizationResult.rows[0]
    if (!authorization) throw new ClaimAuthorizationError(404, 'claim authorization not found')
    if (authorization.status === 'consumed') {
      if (authorization.target_user_id !== targetUserId) {
        throw new ClaimAuthorizationError(409, 'claim authorization is bound to another target')
      }
      const prior = await client.query<{
        id: string
        authorization_id: string
        payload: Record<string, string | number>
        status: ClaimOutboxEvent['status']
      }>(`
        SELECT "id", "authorization_id", "payload", "status"
        FROM "auth_outbox" WHERE "authorization_id" = $1 AND "event_type" = 'account_claim_authorized'
      `, [authorizationId])
      const row = prior.rows[0]
      if (!row) throw new ClaimAuthorizationError(500, 'consumed authorization has no outbox event')
      const payload = row.payload
      if (
        payload.request_hash !== preview.requestHash
        || payload.manifest_hash !== preview.manifestHash
        || payload.manifest_version !== preview.manifestVersion
        || payload.source_version !== preview.sourceVersion
        || payload.target_version !== preview.targetVersion
      ) {
        throw new ClaimAuthorizationError(409, 'claim authorization was confirmed with a different preview')
      }
      await client.query('COMMIT')
      return { id: row.id, authorizationId, payload, status: row.status }
    }
    if (authorization.status !== 'pending' || authorization.expires_at.getTime() <= now.getTime()) {
      throw new ClaimAuthorizationError(409, 'claim authorization is expired or already used')
    }

    const sourceResult = await client.query<{
      is_anonymous: boolean | null
      session_expires_at: Date
    }>(`
      SELECT u."isAnonymous" AS is_anonymous, s."expiresAt" AS session_expires_at
      FROM "user" u JOIN "session" s ON s."userId" = u.id
      WHERE u.id = $1 AND s.id = $2
      FOR UPDATE OF u, s
    `, [authorization.source_user_id, authorization.source_session_id])
    const source = sourceResult.rows[0]
    if (
      !source || source.is_anonymous !== true
      || source.session_expires_at.getTime() <= now.getTime()
    ) {
      throw new ClaimAuthorizationError(409, 'claim source session is no longer valid')
    }
    if (authorization.source_user_id === targetUserId) {
      throw new ClaimAuthorizationError(409, 'claim source and target must differ')
    }

    const eventId = randomUUID()
    const payload = {
      event_id: eventId,
      authorization_id: authorizationId,
      source_owner_id: authorization.source_user_id,
      target_owner_id: targetUserId,
      source_version: preview.sourceVersion,
      target_version: preview.targetVersion,
      idempotency_key: `claim:${authorizationId}`,
      request_hash: preview.requestHash,
      manifest_version: preview.manifestVersion,
      manifest_hash: preview.manifestHash,
    }
    await client.query(`
      UPDATE "claim_authorizations"
      SET "status" = 'consumed', "target_user_id" = $1, "consumed_at" = $2
      WHERE "id" = $3 AND "status" = 'pending'
    `, [targetUserId, now, authorizationId])
    await client.query(`
      INSERT INTO "auth_outbox" (
        "id", "authorization_id", "event_type", "payload", "status", "available_at", "created_at", "updated_at"
      ) VALUES ($1, $2, 'account_claim_authorized', $3::jsonb, 'pending', $4, $4, $4)
    `, [eventId, authorizationId, JSON.stringify(payload), now])
    await client.query('COMMIT')
    return { id: eventId, authorizationId, payload, status: 'pending' }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

function getSqlitePreviewAuthorization(
  db: Database.Database,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  now: Date,
): ClaimPreviewAuthorization {
  const target = db.prepare(`
    SELECT u.isAnonymous AS is_anonymous, u.emailVerified AS email_verified,
           s.expiresAt AS session_expires_at
    FROM user u JOIN session s ON s.userId = u.id
    WHERE u.id = ? AND s.id = ?
  `).get(targetUserId, targetSessionId) as {
    is_anonymous: number | null
    email_verified: number
    session_expires_at: string
  } | undefined
  if (!target || !Number.isFinite(Date.parse(target.session_expires_at))
      || Date.parse(target.session_expires_at) <= now.getTime()) {
    throw new ClaimAuthorizationError(401, 'claim target session is no longer valid')
  }
  if (target.is_anonymous === 1 || target.email_verified !== 1) {
    throw new ClaimAuthorizationError(403, 'claim target must be a verified registered account')
  }
  const authorization = db.prepare(`
    SELECT source_user_id, target_user_id, status, expires_at
    FROM claim_authorizations WHERE id = ?
  `).get(authorizationId) as {
    source_user_id: string
    target_user_id: string | null
    status: string
    expires_at: number
  } | undefined
  if (!authorization) throw new ClaimAuthorizationError(404, 'claim authorization not found')
  if (authorization.target_user_id && authorization.target_user_id !== targetUserId) {
    throw new ClaimAuthorizationError(409, 'claim authorization is bound to another target')
  }
  if (authorization.status !== 'pending' || authorization.expires_at <= now.getTime()) {
    throw new ClaimAuthorizationError(409, 'claim authorization is expired or already used')
  }
  const source = db.prepare(`
    SELECT u.isAnonymous AS is_anonymous, s.expiresAt AS session_expires_at
    FROM user u JOIN session s ON s.userId = u.id
    WHERE u.id = ? AND s.id = (
      SELECT source_session_id FROM claim_authorizations WHERE id = ?
    )
  `).get(authorization.source_user_id, authorizationId) as {
    is_anonymous: number | null
    session_expires_at: string
  } | undefined
  if (!source || source.is_anonymous !== 1 || !Number.isFinite(Date.parse(source.session_expires_at))
      || Date.parse(source.session_expires_at) <= now.getTime()) {
    throw new ClaimAuthorizationError(409, 'claim source session is no longer valid')
  }
  if (authorization.source_user_id === targetUserId) {
    throw new ClaimAuthorizationError(409, 'claim source and target must differ')
  }
  return { sourceUserId: authorization.source_user_id }
}

async function getPostgresPreviewAuthorization(
  pool: Pool,
  authorizationId: string,
  targetUserId: string,
  targetSessionId: string,
  now: Date,
): Promise<ClaimPreviewAuthorization> {
  const result = await pool.query<{
    source_user_id: string
    target_user_id: string | null
    authorization_status: string
    authorization_expires_at: Date
    source_is_anonymous: boolean | null
    source_session_expires_at: Date | null
    target_is_anonymous: boolean | null
    target_email_verified: boolean
    target_session_expires_at: Date
  }>(`
    SELECT a."source_user_id", a."target_user_id", a."status" AS authorization_status,
           a."expires_at" AS authorization_expires_at,
           su."isAnonymous" AS source_is_anonymous, ss."expiresAt" AS source_session_expires_at,
           tu."isAnonymous" AS target_is_anonymous, tu."emailVerified" AS target_email_verified,
           ts."expiresAt" AS target_session_expires_at
    FROM "claim_authorizations" a
    JOIN "user" su ON su.id = a."source_user_id"
    JOIN "session" ss ON ss.id = a."source_session_id" AND ss."userId" = su.id
    JOIN "user" tu ON tu.id = $2
    JOIN "session" ts ON ts.id = $3 AND ts."userId" = tu.id
    WHERE a."id" = $1
  `, [authorizationId, targetUserId, targetSessionId])
  const row = result.rows[0]
  if (!row) throw new ClaimAuthorizationError(404, 'claim authorization or session not found')
  if (row.target_user_id && row.target_user_id !== targetUserId) {
    throw new ClaimAuthorizationError(409, 'claim authorization is bound to another target')
  }
  if (row.authorization_status !== 'pending' || row.authorization_expires_at.getTime() <= now.getTime()) {
    throw new ClaimAuthorizationError(409, 'claim authorization is expired or already used')
  }
  if (row.source_is_anonymous !== true || row.source_session_expires_at === null
      || row.source_session_expires_at.getTime() <= now.getTime()) {
    throw new ClaimAuthorizationError(409, 'claim source session is no longer valid')
  }
  if (row.target_is_anonymous === true || row.target_email_verified !== true
      || row.target_session_expires_at.getTime() <= now.getTime()) {
    throw new ClaimAuthorizationError(403, 'claim target must be a verified registered account')
  }
  if (row.source_user_id === targetUserId) {
    throw new ClaimAuthorizationError(409, 'claim source and target must differ')
  }
  return { sourceUserId: row.source_user_id }
}

function createSqliteAuthorization(
  db: Database.Database,
  sourceUserId: string,
  sourceSessionId: string,
  now: Date,
): ClaimAuthorization {
  const nowMs = now.getTime()
  const transaction = db.transaction(() => {
    const source = db.prepare(`
      SELECT u.isAnonymous AS is_anonymous, s.expiresAt AS session_expires_at
      FROM user u JOIN session s ON s.userId = u.id
      WHERE u.id = ? AND s.id = ?
    `).get(sourceUserId, sourceSessionId) as {
      is_anonymous: number | null
      session_expires_at: string
    } | undefined
    if (!source || Date.parse(source.session_expires_at) <= nowMs) {
      throw new ClaimAuthorizationError(401, 'anonymous source session is unavailable')
    }
    if (source.is_anonymous !== 1) {
      throw new ClaimAuthorizationError(403, 'only an anonymous account can start a claim')
    }
    const sessionExpiresAtMs = Date.parse(source.session_expires_at)
    if (!Number.isFinite(sessionExpiresAtMs)) {
      throw new ClaimAuthorizationError(401, 'anonymous source session is unavailable')
    }

    db.prepare(`
      UPDATE claim_authorizations SET status = 'expired'
      WHERE source_user_id = ? AND status = 'pending' AND expires_at <= ?
    `).run(sourceUserId, nowMs)
    const existing = db.prepare(`
      SELECT id, source_session_id, expires_at
      FROM claim_authorizations
      WHERE source_user_id = ? AND status = 'pending'
    `).get(sourceUserId) as {
      id: string
      source_session_id: string
      expires_at: number
    } | undefined
    if (existing) {
      if (existing.source_session_id !== sourceSessionId) {
        throw new ClaimAuthorizationError(409, 'a claim authorization is already active for this source')
      }
      return { id: existing.id, expiresAt: new Date(existing.expires_at) }
    }

    const expiresAt = new Date(Math.min(nowMs + AUTHORIZATION_TTL_MS, sessionExpiresAtMs))
    if (expiresAt.getTime() <= nowMs) {
      throw new ClaimAuthorizationError(401, 'anonymous source session is unavailable')
    }
    const id = randomUUID()
    db.prepare(`
      INSERT INTO claim_authorizations (
        id, source_user_id, source_session_id, status, expires_at, created_at
      ) VALUES (?, ?, ?, 'pending', ?, ?)
    `).run(id, sourceUserId, sourceSessionId, expiresAt.getTime(), nowMs)
    return { id, expiresAt }
  })

  return transaction.immediate()
}

async function createPostgresAuthorization(
  pool: Pool,
  sourceUserId: string,
  sourceSessionId: string,
  now: Date,
): Promise<ClaimAuthorization> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const source = await client.query<{
      is_anonymous: boolean | null
      session_expires_at: Date
    }>(`
      SELECT u."isAnonymous" AS is_anonymous, s."expiresAt" AS session_expires_at
      FROM "user" u JOIN "session" s ON s."userId" = u.id
      WHERE u.id = $1 AND s.id = $2
      FOR UPDATE OF u, s
    `, [sourceUserId, sourceSessionId])
    const row = source.rows[0]
    if (!row || row.session_expires_at.getTime() <= now.getTime()) {
      throw new ClaimAuthorizationError(401, 'anonymous source session is unavailable')
    }
    if (row.is_anonymous !== true) {
      throw new ClaimAuthorizationError(403, 'only an anonymous account can start a claim')
    }

    await client.query(`
      UPDATE "claim_authorizations" SET "status" = 'expired'
      WHERE "source_user_id" = $1 AND "status" = 'pending' AND "expires_at" <= $2
    `, [sourceUserId, now])
    const existing = await client.query<{
      id: string
      source_session_id: string
      expires_at: Date
    }>(`
      SELECT "id", "source_session_id", "expires_at"
      FROM "claim_authorizations"
      WHERE "source_user_id" = $1 AND "status" = 'pending'
      FOR UPDATE
    `, [sourceUserId])
    const active = existing.rows[0]
    if (active) {
      if (active.source_session_id !== sourceSessionId) {
        throw new ClaimAuthorizationError(409, 'a claim authorization is already active for this source')
      }
      await client.query('COMMIT')
      return { id: active.id, expiresAt: active.expires_at }
    }

    const expiresAt = new Date(Math.min(
      now.getTime() + AUTHORIZATION_TTL_MS,
      row.session_expires_at.getTime(),
    ))
    if (expiresAt.getTime() <= now.getTime()) {
      throw new ClaimAuthorizationError(401, 'anonymous source session is unavailable')
    }
    const id = randomUUID()
    await client.query(`
      INSERT INTO "claim_authorizations" (
        "id", "source_user_id", "source_session_id", "status", "expires_at", "created_at"
      ) VALUES ($1, $2, $3, 'pending', $4, $5)
    `, [id, sourceUserId, sourceSessionId, expiresAt, now])
    await client.query('COMMIT')
    return { id, expiresAt }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
