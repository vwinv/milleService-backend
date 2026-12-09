-- AlterTable
ALTER TABLE "superviseurs"
  ADD COLUMN IF NOT EXISTS "disponible" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS "superviseurs_disponible_idx"
  ON "superviseurs"("disponible");
