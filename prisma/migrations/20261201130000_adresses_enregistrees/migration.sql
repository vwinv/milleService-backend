CREATE TABLE "adresses_enregistrees" (
    "id" TEXT NOT NULL,
    "particulier_id" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "latitude" DECIMAL(10,7),
    "longitude" DECIMAL(10,7),
    "principale" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "adresses_enregistrees_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "adresses_enregistrees_particulier_id_idx" ON "adresses_enregistrees"("particulier_id");

ALTER TABLE "adresses_enregistrees" ADD CONSTRAINT "adresses_enregistrees_particulier_id_fkey" FOREIGN KEY ("particulier_id") REFERENCES "particuliers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
