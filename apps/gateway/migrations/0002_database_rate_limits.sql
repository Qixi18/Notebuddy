-- Shared-instance rate limits must survive restarts and coordinate Gateway workers.
CREATE TABLE "rateLimit" (
  "key" text PRIMARY KEY NOT NULL,
  "count" integer NOT NULL,
  "lastRequest" bigint NOT NULL
);
