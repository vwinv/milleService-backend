-- AlterTable
ALTER TABLE "entreprises" ADD COLUMN IF NOT EXISTS "services_suspended" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "entreprises" ADD COLUMN IF NOT EXISTS "reminded_j10_at" TIMESTAMP(3);

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "StatutFactureEntreprise" AS ENUM ('EN_ATTENTE', 'PARTIELLE', 'PAYEE', 'EN_RETARD', 'ANNULEE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "factures_entreprises" (
    "id" TEXT NOT NULL,
    "entreprise_id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "period_label" TEXT NOT NULL,
    "issued_at" DATE NOT NULL,
    "due_at" DATE NOT NULL,
    "amount_ht" DECIMAL(12,2) NOT NULL,
    "amount_tva" DECIMAL(12,2) NOT NULL,
    "amount_ttc" DECIMAL(12,2) NOT NULL,
    "amount_paid" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "statut" "StatutFactureEntreprise" NOT NULL DEFAULT 'EN_ATTENTE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "factures_entreprises_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "factures_entreprises_reference_key" ON "factures_entreprises"("reference");
CREATE UNIQUE INDEX IF NOT EXISTS "factures_entreprises_entreprise_id_period_key_key" ON "factures_entreprises"("entreprise_id", "period_key");
CREATE INDEX IF NOT EXISTS "factures_entreprises_statut_due_at_idx" ON "factures_entreprises"("statut", "due_at");
CREATE INDEX IF NOT EXISTS "factures_entreprises_entreprise_id_statut_idx" ON "factures_entreprises"("entreprise_id", "statut");
CREATE INDEX IF NOT EXISTS "entreprises_date_fin_idx" ON "entreprises"("date_fin");

-- CreateTable
CREATE TABLE IF NOT EXISTS "paiements_entreprises" (
    "id" TEXT NOT NULL,
    "entreprise_id" TEXT NOT NULL,
    "facture_id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "method" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "paid_at" DATE NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "paiements_entreprises_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "paiements_entreprises_reference_key" ON "paiements_entreprises"("reference");
CREATE INDEX IF NOT EXISTS "paiements_entreprises_entreprise_id_paid_at_idx" ON "paiements_entreprises"("entreprise_id", "paid_at");
CREATE INDEX IF NOT EXISTS "paiements_entreprises_facture_id_idx" ON "paiements_entreprises"("facture_id");

DO $$ BEGIN
  ALTER TABLE "factures_entreprises" ADD CONSTRAINT "factures_entreprises_entreprise_id_fkey" FOREIGN KEY ("entreprise_id") REFERENCES "entreprises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "paiements_entreprises" ADD CONSTRAINT "paiements_entreprises_entreprise_id_fkey" FOREIGN KEY ("entreprise_id") REFERENCES "entreprises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "paiements_entreprises" ADD CONSTRAINT "paiements_entreprises_facture_id_fkey" FOREIGN KEY ("facture_id") REFERENCES "factures_entreprises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
