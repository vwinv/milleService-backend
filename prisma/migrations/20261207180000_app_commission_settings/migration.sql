-- Commission plateforme globale + override optionnel par métier.

CREATE TABLE "app_commission_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "default_rate" DECIMAL(8,6) NOT NULL DEFAULT 0.35,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "app_commission_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "app_commission_settings" ("id", "default_rate", "updated_at")
VALUES ('default', 0.35, CURRENT_TIMESTAMP);

ALTER TABLE "services"
ADD COLUMN "commission_rate" DECIMAL(8,6);
