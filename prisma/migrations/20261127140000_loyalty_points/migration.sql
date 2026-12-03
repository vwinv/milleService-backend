-- Codes de parrainage et solde de points.

ALTER TABLE "users" ADD COLUMN "code_parrainage" TEXT;
ALTER TABLE "users" ADD COLUMN "parraine_par_id" TEXT;

UPDATE "users"
SET "code_parrainage" = upper(substr(md5("id"), 1, 8))
WHERE "code_parrainage" IS NULL;

WITH duplicates AS (
  SELECT
    "id",
    "code_parrainage",
    row_number() OVER (PARTITION BY "code_parrainage" ORDER BY "id") AS rn
  FROM "users"
)
UPDATE "users" AS users
SET "code_parrainage" = substr(duplicates."code_parrainage", 1, 6) || lpad(duplicates.rn::text, 2, '0')
FROM duplicates
WHERE users."id" = duplicates."id"
  AND duplicates.rn > 1;

ALTER TABLE "users" ALTER COLUMN "code_parrainage" SET NOT NULL;
CREATE UNIQUE INDEX "users_code_parrainage_key" ON "users"("code_parrainage");
CREATE INDEX "users_parraine_par_id_idx" ON "users"("parraine_par_id");
ALTER TABLE "users"
  ADD CONSTRAINT "users_parraine_par_id_fkey"
  FOREIGN KEY ("parraine_par_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "particuliers" ADD COLUMN "points" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "prestataires" ADD COLUMN "points" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "prestations" ADD COLUMN "points_utilises" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "prestations" ADD COLUMN "reduction_points_fcfa" INTEGER NOT NULL DEFAULT 0;

CREATE TYPE "PointMovementType" AS ENUM ('PARRAINAGE', 'PRESTATION', 'PAIEMENT', 'CADEAU');

CREATE TABLE "point_movements" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "points" INTEGER NOT NULL,
  "type" "PointMovementType" NOT NULL,
  "reference" TEXT NOT NULL,
  "libelle" TEXT NOT NULL,
  "prestation_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "point_movements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "point_movements_reference_key" ON "point_movements"("reference");
CREATE INDEX "point_movements_user_id_created_at_idx" ON "point_movements"("user_id", "created_at");
CREATE INDEX "point_movements_prestation_id_idx" ON "point_movements"("prestation_id");

ALTER TABLE "point_movements"
  ADD CONSTRAINT "point_movements_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "point_movements"
  ADD CONSTRAINT "point_movements_prestation_id_fkey"
  FOREIGN KEY ("prestation_id") REFERENCES "prestations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
