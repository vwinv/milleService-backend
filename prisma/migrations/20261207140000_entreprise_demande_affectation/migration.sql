-- AlterTable
ALTER TABLE "entreprise_demandes" ADD COLUMN IF NOT EXISTS "superviseur_nom" TEXT;
ALTER TABLE "entreprise_demandes" ADD COLUMN IF NOT EXISTS "prestataire_nom" TEXT;
ALTER TABLE "entreprise_demandes" ADD COLUMN IF NOT EXISTS "prestataire_id" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "entreprise_demandes_prestataire_id_idx" ON "entreprise_demandes"("prestataire_id");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'entreprise_demandes_prestataire_id_fkey'
  ) THEN
    ALTER TABLE "entreprise_demandes"
      ADD CONSTRAINT "entreprise_demandes_prestataire_id_fkey"
      FOREIGN KEY ("prestataire_id") REFERENCES "prestataires"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
