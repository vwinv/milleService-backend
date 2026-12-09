-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "TypeSourceControle" AS ENUM ('PRESTATION_B2C', 'DEMANDE_B2B');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "StatutControleQualite" AS ENUM ('A_VERIFIER', 'EN_VISITE', 'VALIDEE', 'ANOMALIE');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "controles_qualite" (
    "id" TEXT NOT NULL,
    "type_source" "TypeSourceControle" NOT NULL,
    "prestation_id" TEXT,
    "entreprise_demande_id" TEXT,
    "superviseur_id" TEXT,
    "statut" "StatutControleQualite" NOT NULL DEFAULT 'A_VERIFIER',
    "affecte_at" TIMESTAMP(3),
    "demarre_at" TIMESTAMP(3),
    "cloture_at" TIMESTAMP(3),
    "note" TEXT,
    "photos" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "controles_qualite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "controles_qualite_prestation_id_key"
  ON "controles_qualite"("prestation_id");
CREATE UNIQUE INDEX IF NOT EXISTS "controles_qualite_entreprise_demande_id_key"
  ON "controles_qualite"("entreprise_demande_id");
CREATE INDEX IF NOT EXISTS "controles_qualite_superviseur_id_statut_idx"
  ON "controles_qualite"("superviseur_id", "statut");
CREATE INDEX IF NOT EXISTS "controles_qualite_statut_idx"
  ON "controles_qualite"("statut");
CREATE INDEX IF NOT EXISTS "controles_qualite_created_at_idx"
  ON "controles_qualite"("created_at");

DO $$ BEGIN
  ALTER TABLE "controles_qualite"
    ADD CONSTRAINT "controles_qualite_prestation_id_fkey"
    FOREIGN KEY ("prestation_id") REFERENCES "prestations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "controles_qualite"
    ADD CONSTRAINT "controles_qualite_entreprise_demande_id_fkey"
    FOREIGN KEY ("entreprise_demande_id") REFERENCES "entreprise_demandes"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "controles_qualite"
    ADD CONSTRAINT "controles_qualite_superviseur_id_fkey"
    FOREIGN KEY ("superviseur_id") REFERENCES "superviseurs"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
