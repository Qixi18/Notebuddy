ALTER TABLE "rateLimit" ADD COLUMN "requestTimes" bigint[];
CREATE INDEX "rateLimit_lastRequest_idx" ON "rateLimit" ("lastRequest");
