-- Retention / marketing push strategy
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "marketing_push_enabled" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS "users_last_active_at_idx" ON "users"("last_active_at");

CREATE TABLE IF NOT EXISTS "notification_campaign_sends" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "campaign_key" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'sent',
  "meta" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_campaign_sends_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "notification_campaign_sends_user_id_campaign_key_key"
  ON "notification_campaign_sends"("user_id", "campaign_key");

CREATE INDEX IF NOT EXISTS "notification_campaign_sends_user_id_created_at_idx"
  ON "notification_campaign_sends"("user_id", "created_at");

CREATE INDEX IF NOT EXISTS "notification_campaign_sends_campaign_key_created_at_idx"
  ON "notification_campaign_sends"("campaign_key", "created_at");

DO $$ BEGIN
  ALTER TABLE "notification_campaign_sends"
    ADD CONSTRAINT "notification_campaign_sends_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "service_browse_events" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "service_id" TEXT,
  "catalogue_prestation_id" TEXT,
  "browsed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nudge_sent_at" TIMESTAMP(3),
  CONSTRAINT "service_browse_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "service_browse_events_user_id_browsed_at_idx"
  ON "service_browse_events"("user_id", "browsed_at");

CREATE INDEX IF NOT EXISTS "service_browse_events_nudge_sent_at_browsed_at_idx"
  ON "service_browse_events"("nudge_sent_at", "browsed_at");

DO $$ BEGIN
  ALTER TABLE "service_browse_events"
    ADD CONSTRAINT "service_browse_events_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
