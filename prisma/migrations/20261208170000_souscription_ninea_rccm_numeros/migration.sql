ALTER TABLE "souscriptions_entreprises"
ADD COLUMN IF NOT EXISTS "ninea_numero" TEXT,
ADD COLUMN IF NOT EXISTS "rccm_numero" TEXT;
