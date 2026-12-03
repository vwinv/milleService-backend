-- AlterTable
ALTER TABLE "prestataires" ADD COLUMN IF NOT EXISTS "annees_experience" INTEGER;

-- Seed: prestataire 784504052 → 3 ans d'expérience
UPDATE "prestataires" AS p
SET "annees_experience" = 3
FROM "users" AS u
WHERE p."user_id" = u."id"
  AND (
    regexp_replace(COALESCE(p."telephone", ''), '\D', '', 'g') LIKE '%784504052'
    OR regexp_replace(COALESCE(u."email", ''), '\D', '', 'g') LIKE '%784504052%'
  );
