-- AlterTable superviseurs
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "salaire_mensuel" DECIMAL(12,2);
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "date_naissance" DATE;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "lieu_naissance" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "adresse" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "piece_identite" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "type_contrat" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "date_fin_cdd" DATE;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "periode_essai" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "horaires" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "indemnites" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "avantages" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "mode_paiement" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "contrat_url" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "contrat_signe_url" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "contrat_signature_token" TEXT;
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "contrat_envoye_at" TIMESTAMP(3);
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "contrat_signe_at" TIMESTAMP(3);
ALTER TABLE "superviseurs" ADD COLUMN IF NOT EXISTS "signature_url" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "superviseurs_contrat_signature_token_key" ON "superviseurs"("contrat_signature_token");

-- AlterTable prestataires_internes
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "salaire_mensuel" DECIMAL(12,2);
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "date_naissance" DATE;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "lieu_naissance" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "adresse" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "piece_identite" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "type_contrat" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "date_fin_cdd" DATE;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "periode_essai" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "horaires" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "indemnites" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "avantages" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "mode_paiement" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "contrat_url" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "contrat_signe_url" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "contrat_signature_token" TEXT;
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "contrat_envoye_at" TIMESTAMP(3);
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "contrat_signe_at" TIMESTAMP(3);
ALTER TABLE "prestataires_internes" ADD COLUMN IF NOT EXISTS "signature_url" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "prestataires_internes_contrat_signature_token_key" ON "prestataires_internes"("contrat_signature_token");
