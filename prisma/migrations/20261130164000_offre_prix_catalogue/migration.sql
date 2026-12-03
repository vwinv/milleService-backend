ALTER TABLE "offre_prestations"
  ADD COLUMN "catalogue_prestation_id" TEXT;

CREATE UNIQUE INDEX "offre_prestations_prestataire_service_id_catalogue_prestation_id_key"
  ON "offre_prestations"("prestataire_service_id", "catalogue_prestation_id");

CREATE INDEX "offre_prestations_catalogue_prestation_id_idx"
  ON "offre_prestations"("catalogue_prestation_id");

ALTER TABLE "offre_prestations"
  ADD CONSTRAINT "offre_prestations_catalogue_prestation_id_fkey"
  FOREIGN KEY ("catalogue_prestation_id") REFERENCES "catalogue_prestations"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
