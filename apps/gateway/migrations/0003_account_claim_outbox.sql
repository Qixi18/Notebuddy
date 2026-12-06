-- Gateway-owned one-time claim authorizations and durable cross-database events.
CREATE TABLE "claim_authorizations" (
  "id" text PRIMARY KEY NOT NULL,
  "source_user_id" text NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  "source_session_id" text NOT NULL,
  "target_user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "status" text NOT NULL CHECK ("status" IN ('pending', 'consumed', 'cancelled', 'expired')),
  "expires_at" timestamptz NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "consumed_at" timestamptz
);
CREATE INDEX "claim_authorizations_source_status_idx"
  ON "claim_authorizations"("source_user_id", "status", "expires_at");
CREATE UNIQUE INDEX "claim_authorizations_one_pending_per_source_idx"
  ON "claim_authorizations"("source_user_id") WHERE "status" = 'pending';

CREATE TABLE "auth_outbox" (
  "id" text PRIMARY KEY NOT NULL,
  "authorization_id" text NOT NULL REFERENCES "claim_authorizations"("id") ON DELETE RESTRICT,
  "event_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "status" text NOT NULL CHECK ("status" IN ('pending', 'delivering', 'delivered', 'rejected')),
  "attempts" integer NOT NULL DEFAULT 0 CHECK ("attempts" >= 0),
  "last_error_code" text,
  "available_at" timestamptz NOT NULL DEFAULT now(),
  "lease_until" timestamptz,
  "delivered_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("authorization_id", "event_type")
);
CREATE INDEX "auth_outbox_delivery_idx"
  ON "auth_outbox"("status", "available_at", "lease_until");
