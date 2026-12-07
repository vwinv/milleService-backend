-- CreateTable
CREATE TABLE "superviseurs" (
    "id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "telephone" TEXT,
    "avatar_url" TEXT,
    "zones" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "superviseurs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "superviseurs_email_key" ON "superviseurs"("email");

-- CreateIndex
CREATE INDEX "superviseurs_actif_idx" ON "superviseurs"("actif");

-- AlterTable
ALTER TABLE "entreprise_demandes" ADD COLUMN "superviseur_id" TEXT;

-- CreateIndex
CREATE INDEX "entreprise_demandes_superviseur_id_idx" ON "entreprise_demandes"("superviseur_id");

-- AddForeignKey
ALTER TABLE "entreprise_demandes" ADD CONSTRAINT "entreprise_demandes_superviseur_id_fkey" FOREIGN KEY ("superviseur_id") REFERENCES "superviseurs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
