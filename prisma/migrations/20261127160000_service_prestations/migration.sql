CREATE TABLE "offre_prestations" (
  "id" TEXT NOT NULL,
  "prestataire_service_id" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,
  "description" TEXT,
  "prix" DECIMAL(10,2),
  "actif" BOOLEAN NOT NULL DEFAULT true,
  "ordre" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "offre_prestations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "demande_prestations" (
  "id" TEXT NOT NULL,
  "prestation_id" TEXT NOT NULL,
  "offre_prestation_id" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,
  "prix" DECIMAL(10,2),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "demande_prestations_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "offre_prestations_prestataire_service_id_ordre_idx"
  ON "offre_prestations"("prestataire_service_id", "ordre");

CREATE UNIQUE INDEX "demande_prestations_prestation_id_offre_prestation_id_key"
  ON "demande_prestations"("prestation_id", "offre_prestation_id");

CREATE INDEX "demande_prestations_offre_prestation_id_idx"
  ON "demande_prestations"("offre_prestation_id");

ALTER TABLE "offre_prestations"
  ADD CONSTRAINT "offre_prestations_prestataire_service_id_fkey"
  FOREIGN KEY ("prestataire_service_id") REFERENCES "prestataire_services"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "demande_prestations"
  ADD CONSTRAINT "demande_prestations_prestation_id_fkey"
  FOREIGN KEY ("prestation_id") REFERENCES "prestations"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "demande_prestations"
  ADD CONSTRAINT "demande_prestations_offre_prestation_id_fkey"
  FOREIGN KEY ("offre_prestation_id") REFERENCES "offre_prestations"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
