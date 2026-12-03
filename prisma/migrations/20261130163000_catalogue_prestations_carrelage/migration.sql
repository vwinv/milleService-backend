CREATE TABLE "catalogue_prestations" (
  "id" TEXT NOT NULL,
  "service_id" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,
  "ordre" INTEGER NOT NULL DEFAULT 0,
  "actif" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "catalogue_prestations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "catalogue_prestations_service_id_libelle_key"
  ON "catalogue_prestations"("service_id", "libelle");

CREATE INDEX "catalogue_prestations_service_id_ordre_idx"
  ON "catalogue_prestations"("service_id", "ordre");

ALTER TABLE "catalogue_prestations"
  ADD CONSTRAINT "catalogue_prestations_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "catalogue_prestations" (
  "id",
  "service_id",
  "libelle",
  "ordre",
  "actif",
  "created_at",
  "updated_at"
)
SELECT
  'catalogue_carrelage_' || t.ordre,
  s.id,
  t.libelle,
  t.ordre,
  true,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "services" s
JOIN (
  VALUES
    (1, 'Prise de mesures et calepinage'),
    (2, 'Préparation du support'),
    (3, 'Pose de carrelage mural'),
    (4, 'Pose de carrelage au sol'),
    (5, 'Réalisation de pentes'),
    (6, 'Jointoiement et finitions'),
    (7, 'Réparation de carrelage')
) AS t(ordre, libelle) ON true
WHERE s.slug = 'carrelage';
