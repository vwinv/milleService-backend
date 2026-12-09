CREATE TABLE IF NOT EXISTS "app_legal_settings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "siege" TEXT,
  "rccm" TEXT,
  "ninea" TEXT,
  "representant" TEXT,
  "fonction" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by" TEXT,

  CONSTRAINT "app_legal_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "app_legal_settings" ("id")
VALUES ('default')
ON CONFLICT ("id") DO NOTHING;
