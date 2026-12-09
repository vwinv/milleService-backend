-- Draft / données éditables du contrat généré
ALTER TABLE "souscriptions_entreprises"
ADD COLUMN IF NOT EXISTS "contrat_data" JSONB;
