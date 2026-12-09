-- Nouveau parcours souscription entreprise : documents PDF, suivi protégé, contrat.

ALTER TYPE "StatutSouscriptionEntreprise" ADD VALUE IF NOT EXISTS 'DOCS_DEMANDES';
ALTER TYPE "StatutSouscriptionEntreprise" ADD VALUE IF NOT EXISTS 'ACCEPTEE';
ALTER TYPE "StatutSouscriptionEntreprise" ADD VALUE IF NOT EXISTS 'CONTRAT_ENVOYE';
ALTER TYPE "StatutSouscriptionEntreprise" ADD VALUE IF NOT EXISTS 'CONTRAT_SIGNE';

CREATE TYPE "TypeDocumentSouscription" AS ENUM (
  'BON_COMMANDE',
  'NINEA',
  'RCCM',
  'PIECE_IDENTITE'
);

CREATE TYPE "StatutDocumentSouscription" AS ENUM (
  'EN_ATTENTE',
  'VALIDE',
  'A_REMPLACER',
  'REFUSE'
);

ALTER TABLE "souscriptions_entreprises"
  ADD COLUMN IF NOT EXISTS "suivi_password_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "motif_admin" TEXT,
  ADD COLUMN IF NOT EXISTS "contrat_url" TEXT,
  ADD COLUMN IF NOT EXISTS "contrat_envoye_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "contrat_signe_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "signature_nom" TEXT,
  ADD COLUMN IF NOT EXISTS "signature_ip" TEXT;

CREATE TABLE IF NOT EXISTS "souscriptions_entreprises_documents" (
  "id" TEXT NOT NULL,
  "souscription_id" TEXT NOT NULL,
  "type" "TypeDocumentSouscription" NOT NULL,
  "url" TEXT NOT NULL,
  "file_name" TEXT,
  "statut" "StatutDocumentSouscription" NOT NULL DEFAULT 'EN_ATTENTE',
  "motif" TEXT,
  "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "souscriptions_entreprises_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "souscriptions_entreprises_documents_souscription_id_type_key"
  ON "souscriptions_entreprises_documents"("souscription_id", "type");

CREATE INDEX IF NOT EXISTS "souscriptions_entreprises_documents_souscription_id_idx"
  ON "souscriptions_entreprises_documents"("souscription_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'souscriptions_entreprises_documents_souscription_id_fkey'
  ) THEN
    ALTER TABLE "souscriptions_entreprises_documents"
      ADD CONSTRAINT "souscriptions_entreprises_documents_souscription_id_fkey"
      FOREIGN KEY ("souscription_id") REFERENCES "souscriptions_entreprises"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
