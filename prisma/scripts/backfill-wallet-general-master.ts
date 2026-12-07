/**
 * Aligne le ledger sur le modèle « wallet général = caisse maître ».
 *
 * 1) PRESTATION GENERAL : amount = brut (meta.gross), pas seulement la fee
 * 2) Crée l’écriture GENERAL manquante si seule la part prestataire existait
 * 3) Crédite le GENERAL pour chaque paiement entreprise pas encore miroiré
 * 4) Recalcule balance(GENERAL) =
 *      Σ PRESTATION.gross + Σ ABONNEMENT − Σ RETRAIT_PLATEFORME − Σ RETRAIT_PRESTATAIRE
 *
 * Usage : npx ts-node --esm prisma/scripts/backfill-wallet-general-master.ts
 *     ou : npx tsx prisma/scripts/backfill-wallet-general-master.ts
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  PrismaClient,
  TransactionType,
  WalletType,
} from "../../generated/prisma/client.js";

let connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL est requis");

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function metaNum(meta: unknown, key: string): number | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const v = (meta as Record<string, unknown>)[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return null;
}

async function main() {
  const general = await prisma.wallet.findFirst({
    where: { type: WalletType.GENERAL },
  });
  if (!general) {
    throw new Error("Wallet GENERAL introuvable");
  }

  const prestTxs = await prisma.walletTransaction.findMany({
    where: {
      type: TransactionType.PRESTATION,
      wallet: { type: WalletType.PRESTATAIRE },
    },
    select: {
      id: true,
      prestationId: true,
      amount: true,
      meta: true,
      createdByUserId: true,
      createdAt: true,
    },
  });

  let updatedGross = 0;
  let createdMissing = 0;

  for (const ptx of prestTxs) {
    if (!ptx.prestationId) continue;
    const gross =
      metaNum(ptx.meta, "gross") ??
      (() => {
        const fee = metaNum(ptx.meta, "fee") ?? 0;
        return round2(Number(ptx.amount) + fee);
      })();
    const fee = metaNum(ptx.meta, "fee");
    const net = metaNum(ptx.meta, "net") ?? Number(ptx.amount);

    const existingGeneral = await prisma.walletTransaction.findFirst({
      where: {
        walletId: general.id,
        type: TransactionType.PRESTATION,
        prestationId: ptx.prestationId,
      },
    });

    const meta = {
      ...((ptx.meta && typeof ptx.meta === "object" && !Array.isArray(ptx.meta)
        ? ptx.meta
        : {}) as Record<string, unknown>),
      gross,
      fee: fee ?? round2(gross - net),
      net,
      backfilled: true,
    };

    if (existingGeneral) {
      if (Number(existingGeneral.amount) !== gross) {
        await prisma.walletTransaction.update({
          where: { id: existingGeneral.id },
          data: {
            amount: gross,
            meta,
          },
        });
        updatedGross += 1;
      }
    } else {
      await prisma.walletTransaction.create({
        data: {
          walletId: general.id,
          type: TransactionType.PRESTATION,
          amount: gross,
          prestationId: ptx.prestationId,
          createdByUserId: ptx.createdByUserId,
          createdAt: ptx.createdAt,
          meta,
        },
      });
      createdMissing += 1;
    }
  }

  // Paiements entreprise → écriture ABONNEMENT GENERAL si absente
  const paiements = await prisma.paiementEntreprise.findMany({
    select: {
      id: true,
      entrepriseId: true,
      factureId: true,
      amount: true,
      method: true,
      reference: true,
      paidAt: true,
      createdAt: true,
    },
  });

  let entrepriseCredited = 0;
  for (const pay of paiements) {
    const already = await prisma.walletTransaction.findFirst({
      where: {
        walletId: general.id,
        type: TransactionType.ABONNEMENT,
        meta: {
          path: ["paiementId"],
          equals: pay.id,
        },
      },
    });
    if (already) continue;
    await prisma.walletTransaction.create({
      data: {
        walletId: general.id,
        type: TransactionType.ABONNEMENT,
        amount: Number(pay.amount),
        createdAt: pay.createdAt,
        meta: {
          source: "entreprise",
          entrepriseId: pay.entrepriseId,
          factureId: pay.factureId,
          paiementId: pay.id,
          reference: pay.reference,
          method: pay.method,
          backfilled: true,
        },
      },
    });
    entrepriseCredited += 1;
  }

  // Recalcule le solde GENERAL depuis le ledger
  const [creditsPrestation, creditsAbo, debitsPlateforme, debitsPrestataire] =
    await Promise.all([
      prisma.walletTransaction.aggregate({
        where: {
          walletId: general.id,
          type: TransactionType.PRESTATION,
        },
        _sum: { amount: true },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          walletId: general.id,
          type: TransactionType.ABONNEMENT,
        },
        _sum: { amount: true },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          walletId: general.id,
          type: TransactionType.RETRAIT_PLATEFORME,
        },
        _sum: { amount: true },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          walletId: general.id,
          type: TransactionType.RETRAIT_PRESTATAIRE,
        },
        _sum: { amount: true },
      }),
    ]);

  // Retraits prestataires historiques (TRAITE) sans écriture RETRAIT_PRESTATAIRE :
  // on les matérialise pour que le recalcul du solde soit exact.
  const traites = await prisma.withdrawalRequest.findMany({
    where: { status: "TRAITE" },
    select: { id: true, prestataireId: true, meta: true, updatedAt: true },
  });

  let mirroredWithdrawals = 0;
  for (const wr of traites) {
    const amount = metaNum(wr.meta, "amount");
    if (amount == null || amount <= 0) continue;
    const exists = await prisma.walletTransaction.findFirst({
      where: {
        walletId: general.id,
        type: TransactionType.RETRAIT_PRESTATAIRE,
        meta: {
          path: ["withdrawalRequestId"],
          equals: wr.id,
        },
      },
    });
    if (exists) continue;
    await prisma.walletTransaction.create({
      data: {
        walletId: general.id,
        type: TransactionType.RETRAIT_PRESTATAIRE,
        amount,
        createdAt: wr.updatedAt,
        meta: {
          withdrawalRequestId: wr.id,
          prestataireId: wr.prestataireId,
          backfilled: true,
        },
      },
    });
    mirroredWithdrawals += 1;
  }

  const debitsPrestataire2 = await prisma.walletTransaction.aggregate({
    where: {
      walletId: general.id,
      type: TransactionType.RETRAIT_PRESTATAIRE,
    },
    _sum: { amount: true },
  });

  const inPresta = Number(creditsPrestation._sum.amount ?? 0);
  const inAbo = Number(creditsAbo._sum.amount ?? 0);
  const outPlat = Number(debitsPlateforme._sum.amount ?? 0);
  const outPrest = Number(debitsPrestataire2._sum.amount ?? 0);
  const target = round2(inPresta + inAbo - outPlat - outPrest);

  const before = Number(general.balance);
  await prisma.wallet.update({
    where: { id: general.id },
    data: { balance: target },
  });

  console.log("Backfill wallet GENERAL OK");
  console.log("  prestation amounts updated :", updatedGross);
  console.log("  prestation GENERAL created :", createdMissing);
  console.log("  entreprise credits created :", entrepriseCredited);
  console.log("  retrait mirrors created    :", mirroredWithdrawals);
  console.log("  balance before             :", before);
  console.log("  balance after (target)     :", target);
  console.log("    + prestations            :", inPresta);
  console.log("    + abonnements            :", inAbo);
  console.log("    - retraits plateforme    :", outPlat);
  console.log("    - retraits prestataire   :", outPrest);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
