-- Coordonnées du lieu d'intervention (adresse choisie par le client, pas sa position GPS live).
ALTER TABLE "prestations"
  ADD COLUMN IF NOT EXISTS "latitude" DECIMAL(10, 7),
  ADD COLUMN IF NOT EXISTS "longitude" DECIMAL(10, 7);
