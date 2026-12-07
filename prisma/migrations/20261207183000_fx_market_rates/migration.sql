-- Taux marché + flags « utiliser le taux référentiel »

ALTER TABLE "app_fx_rates"
ADD COLUMN "market_xof_per_usd" DECIMAL(18,6),
ADD COLUMN "market_xof_per_eur" DECIMAL(18,6),
ADD COLUMN "market_eur_per_usd" DECIMAL(18,6),
ADD COLUMN "market_fetched_at" TIMESTAMP(3),
ADD COLUMN "use_market_xof_usd" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "use_market_xof_eur" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "use_market_eur_usd" BOOLEAN NOT NULL DEFAULT true;

UPDATE "app_fx_rates"
SET
  "market_xof_per_usd" = "xof_per_usd",
  "market_xof_per_eur" = "xof_per_eur",
  "market_eur_per_usd" = "eur_per_usd",
  "market_fetched_at" = CURRENT_TIMESTAMP
WHERE "id" = 'default';
