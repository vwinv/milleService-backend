-- Campagnes SMS admin

CREATE TABLE "sms_campaigns" (
    "id" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "sent_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recipients" JSONB,

    CONSTRAINT "sms_campaigns_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sms_campaigns_created_at_idx" ON "sms_campaigns"("created_at");
