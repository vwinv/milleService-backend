-- AlterTable
ALTER TABLE "avis_prestataire" ADD COLUMN IF NOT EXISTS "anonyme" BOOLEAN NOT NULL DEFAULT false;
