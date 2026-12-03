-- CreateEnum
CREATE TYPE "AppPlatform" AS ENUM ('IOS', 'ANDROID');

-- CreateTable
CREATE TABLE "app_version_policies" (
    "id" TEXT NOT NULL,
    "platform" "AppPlatform" NOT NULL,
    "min_version" TEXT NOT NULL,
    "latest_version" TEXT NOT NULL,
    "min_build_number" INTEGER,
    "store_url" TEXT,
    "force_message" TEXT,
    "soft_message" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_version_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "app_version_policies_platform_key" ON "app_version_policies"("platform");

-- Seed initial (pas de force update tant que min = latest = 1.0.0)
INSERT INTO "app_version_policies" ("id", "platform", "min_version", "latest_version", "store_url", "force_message", "soft_message", "enabled", "created_at", "updated_at")
VALUES
  (
    'seed_app_version_ios',
    'IOS',
    '1.0.0',
    '1.0.0',
    NULL,
    'Une nouvelle version de Mille Services est requise pour continuer.',
    'Une nouvelle version de Mille Services est disponible.',
    true,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  ),
  (
    'seed_app_version_android',
    'ANDROID',
    '1.0.0',
    '1.0.0',
    NULL,
    'Une nouvelle version de Mille Services est requise pour continuer.',
    'Une nouvelle version de Mille Services est disponible.',
    true,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
  );
