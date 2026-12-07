-- AlterTable
ALTER TABLE "entreprises" ADD COLUMN "slug" TEXT;

-- Backfill existing rows
UPDATE "entreprises"
SET "slug" = lower(regexp_replace(regexp_replace(trim(nom), '[^a-zA-Z0-9]+', '-', 'g'), '(^-|-$)', '', 'g'))
WHERE "slug" IS NULL OR "slug" = '';

-- Ensure uniqueness for collisions
WITH ranked AS (
  SELECT id, slug, ROW_NUMBER() OVER (PARTITION BY slug ORDER BY created_at) AS rn
  FROM "entreprises"
)
UPDATE "entreprises" e
SET slug = e.slug || '-' || ranked.rn
FROM ranked
WHERE e.id = ranked.id AND ranked.rn > 1;

-- Fallback if empty after sanitize
UPDATE "entreprises"
SET "slug" = 'entreprise-' || substr(id, 1, 8)
WHERE "slug" IS NULL OR "slug" = '';

ALTER TABLE "entreprises" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX "entreprises_slug_key" ON "entreprises"("slug");
