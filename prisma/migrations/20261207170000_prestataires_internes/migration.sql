-- CreateTable
CREATE TABLE "prestataires_internes" (
    "id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "telephone" TEXT,
    "service_id" TEXT,
    "quartier" TEXT,
    "avatar_url" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prestataires_internes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prestataires_internes_actif_idx" ON "prestataires_internes"("actif");

-- CreateIndex
CREATE INDEX "prestataires_internes_service_id_idx" ON "prestataires_internes"("service_id");

-- AddForeignKey
ALTER TABLE "prestataires_internes" ADD CONSTRAINT "prestataires_internes_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "entreprise_demandes" ADD COLUMN "prestataire_interne_id" TEXT;

-- CreateIndex
CREATE INDEX "entreprise_demandes_prestataire_interne_id_idx" ON "entreprise_demandes"("prestataire_interne_id");

-- AddForeignKey
ALTER TABLE "entreprise_demandes" ADD CONSTRAINT "entreprise_demandes_prestataire_interne_id_fkey" FOREIGN KEY ("prestataire_interne_id") REFERENCES "prestataires_internes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
