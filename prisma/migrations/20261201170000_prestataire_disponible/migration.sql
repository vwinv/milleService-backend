-- Disponibilité (recevoir des demandes) séparée de l'activation compte (actif).
ALTER TABLE "prestataires" ADD COLUMN IF NOT EXISTS "disponible" BOOLEAN NOT NULL DEFAULT true;

-- Copier l'ancien sens "offline" depuis actif, puis réactiver les comptes vérifiés.
UPDATE "prestataires"
SET "disponible" = "actif";

UPDATE "prestataires"
SET "actif" = true
WHERE "statut_verification" = 'VERIFIE';
