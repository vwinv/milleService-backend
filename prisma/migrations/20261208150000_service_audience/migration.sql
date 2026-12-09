-- Audience des métiers : domestique / professionnel / les deux.

CREATE TYPE "ServiceAudience" AS ENUM ('DOMESTIQUE', 'PROFESSIONNEL', 'LES_DEUX');

ALTER TABLE "services"
  ADD COLUMN IF NOT EXISTS "audience" "ServiceAudience" NOT NULL DEFAULT 'LES_DEUX';

CREATE INDEX IF NOT EXISTS "services_audience_actif_idx"
  ON "services"("audience", "actif");
