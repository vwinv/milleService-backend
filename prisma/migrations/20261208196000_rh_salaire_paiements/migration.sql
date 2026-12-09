-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "TransactionType_new" AS ENUM ('PRESTATION', 'ABONNEMENT', 'RETRAIT_PLATEFORME', 'RETRAIT_PRESTATAIRE', 'SALAIRE_RH');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Prefer ALTER TYPE ADD VALUE when possible (Postgres)
DO $$ BEGIN
  ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'SALAIRE_RH';
EXCEPTION
  WHEN others THEN NULL;
END $$;

-- CreateEnum RhSalarieKind
DO $$ BEGIN
  CREATE TYPE "RhSalarieKind" AS ENUM ('SUPERVISEUR', 'PRESTATAIRE_INTERNE');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "rh_salaire_paiements" (
    "id" TEXT NOT NULL,
    "periode" TEXT NOT NULL,
    "kind" "RhSalarieKind" NOT NULL,
    "subject_id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "montant" DECIMAL(12,2) NOT NULL,
    "paid_at" TIMESTAMP(3) NOT NULL,
    "paid_by_user_id" TEXT,
    "wallet_transaction_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rh_salaire_paiements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rh_salaire_paiements_periode_kind_subject_id_key"
  ON "rh_salaire_paiements"("periode", "kind", "subject_id");
CREATE INDEX IF NOT EXISTS "rh_salaire_paiements_periode_idx" ON "rh_salaire_paiements"("periode");
CREATE INDEX IF NOT EXISTS "rh_salaire_paiements_subject_id_idx" ON "rh_salaire_paiements"("subject_id");
