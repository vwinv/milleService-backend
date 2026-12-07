-- AlterTable: champs contact site attendus par le schéma Prisma
ALTER TABLE "entreprise_sites"
  ADD COLUMN IF NOT EXISTS "contact" TEXT,
  ADD COLUMN IF NOT EXISTS "telephone" TEXT,
  ADD COLUMN IF NOT EXISTS "acces" TEXT;
