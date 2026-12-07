-- AlterEnum
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'ENTREPRISE';

-- CreateEnum
CREATE TYPE "StatutSouscriptionEntreprise" AS ENUM ('RECUE', 'EN_ETUDE', 'PROPOSITION', 'CONTRAT', 'ACTIVE', 'REFUSEE');

-- CreateEnum
CREATE TYPE "StatutEntrepriseDemande" AS ENUM ('EN_ATTENTE', 'EN_COURS', 'TERMINEE', 'ANNULEE');

-- CreateTable
CREATE TABLE "offres_entreprises" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tag" TEXT,
    "featured" BOOLEAN NOT NULL DEFAULT false,
    "price" DECIMAL(12,2),
    "unit" TEXT NOT NULL DEFAULT 'FCFA HT / mois',
    "description" TEXT NOT NULL,
    "cta" TEXT NOT NULL,
    "included" JSONB NOT NULL,
    "conditions" JSONB NOT NULL,
    "advantages" JSONB NOT NULL,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "ordre" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offres_entreprises_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "offres_entreprises_comparaison" (
    "id" TEXT NOT NULL,
    "libelle" TEXT NOT NULL,
    "valeurs" JSONB NOT NULL,
    "ordre" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "offres_entreprises_comparaison_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entreprises" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "secteur" TEXT,
    "telephone" TEXT,
    "adresse" TEXT,
    "email_contact" TEXT,
    "representant" TEXT,
    "fonction" TEXT,
    "offre_id" TEXT,
    "date_debut" DATE,
    "date_fin" DATE,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entreprises_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "souscriptions_entreprises" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "offre_id" TEXT NOT NULL,
    "entreprise_nom" TEXT NOT NULL,
    "secteur" TEXT,
    "representant" TEXT NOT NULL,
    "fonction" TEXT,
    "email" TEXT NOT NULL,
    "telephone" TEXT NOT NULL,
    "adresse" TEXT,
    "info" TEXT,
    "accepte_contact" BOOLEAN NOT NULL DEFAULT true,
    "statut" "StatutSouscriptionEntreprise" NOT NULL DEFAULT 'RECUE',
    "entreprise_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "souscriptions_entreprises_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entreprise_sites" (
    "id" TEXT NOT NULL,
    "entreprise_id" TEXT NOT NULL,
    "nom" TEXT NOT NULL,
    "adresse" TEXT,
    "ville" TEXT,
    "actif" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entreprise_sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entreprise_demandes" (
    "id" TEXT NOT NULL,
    "entreprise_id" TEXT NOT NULL,
    "site_id" TEXT,
    "titre" TEXT NOT NULL,
    "description" TEXT,
    "service_type" TEXT,
    "statut" "StatutEntrepriseDemande" NOT NULL DEFAULT 'EN_ATTENTE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entreprise_demandes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "offres_entreprises_code_key" ON "offres_entreprises"("code");
CREATE INDEX "offres_entreprises_actif_ordre_idx" ON "offres_entreprises"("actif", "ordre");
CREATE UNIQUE INDEX "entreprises_user_id_key" ON "entreprises"("user_id");
CREATE INDEX "entreprises_actif_idx" ON "entreprises"("actif");
CREATE UNIQUE INDEX "souscriptions_entreprises_reference_key" ON "souscriptions_entreprises"("reference");
CREATE INDEX "souscriptions_entreprises_statut_created_at_idx" ON "souscriptions_entreprises"("statut", "created_at");
CREATE INDEX "souscriptions_entreprises_email_idx" ON "souscriptions_entreprises"("email");
CREATE INDEX "entreprise_sites_entreprise_id_idx" ON "entreprise_sites"("entreprise_id");
CREATE INDEX "entreprise_demandes_entreprise_id_statut_idx" ON "entreprise_demandes"("entreprise_id", "statut");
CREATE INDEX "entreprise_demandes_site_id_idx" ON "entreprise_demandes"("site_id");

-- AddForeignKey
ALTER TABLE "entreprises" ADD CONSTRAINT "entreprises_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "entreprises" ADD CONSTRAINT "entreprises_offre_id_fkey" FOREIGN KEY ("offre_id") REFERENCES "offres_entreprises"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "souscriptions_entreprises" ADD CONSTRAINT "souscriptions_entreprises_offre_id_fkey" FOREIGN KEY ("offre_id") REFERENCES "offres_entreprises"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "souscriptions_entreprises" ADD CONSTRAINT "souscriptions_entreprises_entreprise_id_fkey" FOREIGN KEY ("entreprise_id") REFERENCES "entreprises"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "entreprise_sites" ADD CONSTRAINT "entreprise_sites_entreprise_id_fkey" FOREIGN KEY ("entreprise_id") REFERENCES "entreprises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "entreprise_demandes" ADD CONSTRAINT "entreprise_demandes_entreprise_id_fkey" FOREIGN KEY ("entreprise_id") REFERENCES "entreprises"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "entreprise_demandes" ADD CONSTRAINT "entreprise_demandes_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "entreprise_sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;
