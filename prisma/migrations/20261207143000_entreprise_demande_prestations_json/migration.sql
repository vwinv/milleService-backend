-- AlterTable: colonne prestations (JSON) attendue par le schéma Prisma
ALTER TABLE "entreprise_demandes"
  ADD COLUMN IF NOT EXISTS "prestations" JSONB NOT NULL DEFAULT '[]'::jsonb;
