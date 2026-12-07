-- AlterEnum
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'SUPERVISEUR';

-- AlterTable
ALTER TABLE "superviseurs" ADD COLUMN "user_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "superviseurs_user_id_key" ON "superviseurs"("user_id");

-- AddForeignKey
ALTER TABLE "superviseurs" ADD CONSTRAINT "superviseurs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
