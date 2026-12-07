-- AlterEnum: écriture miroir retrait prestataire sur le wallet général
ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'RETRAIT_PRESTATAIRE';
