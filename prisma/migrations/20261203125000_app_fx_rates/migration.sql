-- CreateTable
CREATE TABLE "app_fx_rates" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "xof_per_usd" DECIMAL(18,6) NOT NULL DEFAULT 600,
    "xof_per_eur" DECIMAL(18,6) NOT NULL DEFAULT 655,
    "eur_per_usd" DECIMAL(18,6) NOT NULL DEFAULT 0.92,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "app_fx_rates_pkey" PRIMARY KEY ("id")
);

-- Seed singleton
INSERT INTO "app_fx_rates" ("id", "xof_per_usd", "xof_per_eur", "eur_per_usd", "updated_at")
VALUES ('default', 600, 655, 0.92, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
