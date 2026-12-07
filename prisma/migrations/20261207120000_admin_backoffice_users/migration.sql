-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_administrateur" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "display_name" TEXT;

-- Bootstrap: promote the oldest ADMIN as administrateur if none yet
WITH oldest AS (
  SELECT id
  FROM "users"
  WHERE "role" = 'ADMIN'
  ORDER BY "created_at" ASC
  LIMIT 1
)
UPDATE "users" u
SET "is_administrateur" = true
FROM oldest
WHERE u.id = oldest.id
  AND NOT EXISTS (
    SELECT 1 FROM "users" u2
    WHERE u2."role" = 'ADMIN' AND u2."is_administrateur" = true
  );
