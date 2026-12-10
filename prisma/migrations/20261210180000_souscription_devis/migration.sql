-- AlterEnum
ALTER TYPE "StatutSouscriptionEntreprise" ADD VALUE 'DEVIS_ENVOYE';

-- AlterTable
ALTER TABLE "souscriptions_entreprises"
  ADD COLUMN "devis_montant" DECIMAL(12,2),
  ADD COLUMN "devis_duree_mois" INTEGER,
  ADD COLUMN "devis_valide_jusquau" DATE,
  ADD COLUMN "devis_note" TEXT,
  ADD COLUMN "devis_url" TEXT,
  ADD COLUMN "devis_envoye_at" TIMESTAMP(3),
  ADD COLUMN "devis_accepte_at" TIMESTAMP(3),
  ADD COLUMN "devis_reponse_note" TEXT;

-- AlterTable
ALTER TABLE "entreprises" ADD COLUMN "prix_convenu_ht" DECIMAL(12,2);
