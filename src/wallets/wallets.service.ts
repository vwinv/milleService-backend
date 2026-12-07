import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { TransactionType, WalletType } from "../../generated/prisma/client.js";
import { computePlatformTakePrestationFcfa } from "../prestations/prestation-billing.util.js";
import { CommissionService } from "../commission/commission.service.js";

type TxClient = PrismaService | Parameters<PrismaService["$transaction"]>[0];

@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commission: CommissionService,
  ) {}

  get commissionRate() {
    return this.commission.peekDefaultRate();
  }

  /** Recharge le taux global depuis la DB (avant un settle). */
  async refreshCommissionRate() {
    await this.commission.getSettings(true);
  }

  async ensureGeneralWallet(tx?: any) {
    const client = tx ?? this.prisma;
    const existing = await client.wallet.findFirst({
      where: { type: WalletType.GENERAL },
    });
    if (existing) return existing;
    return client.wallet.create({
      data: { type: WalletType.GENERAL },
    });
  }

  async ensurePrestataireWallet(prestataireId: string, tx?: any) {
    const client = tx ?? this.prisma;
    const existing = await client.wallet.findUnique({
      where: { prestataireId },
    });
    if (existing) return existing;
    return client.wallet.create({
      data: { type: WalletType.PRESTATAIRE, prestataireId },
    });
  }

  async creditWallet(params: {
    walletId: string;
    amount: number;
    type: TransactionType;
    prestationId?: string;
    abonnementId?: string;
    offreId?: string;
    createdByUserId?: string;
    meta?: any;
    tx?: any;
  }) {
    const client = params.tx ?? this.prisma;
    const amount = Number(params.amount);
    if (!(amount > 0) || Number.isNaN(amount)) {
      throw new BadRequestException("Montant de crédit invalide");
    }
    const walletBefore = await client.wallet.findUnique({
      where: { id: params.walletId },
      select: { balance: true, balancePlafond: true },
    });
    if (!walletBefore) {
      throw new BadRequestException("Wallet introuvable");
    }
    const balance = Number(walletBefore.balance);
    const plafond =
      walletBefore.balancePlafond != null
        ? Number(walletBefore.balancePlafond)
        : null;
    const nextBalance = Math.round((balance + amount) * 100) / 100;
    if (plafond != null && !Number.isNaN(plafond) && nextBalance > plafond) {
      throw new BadRequestException(
        `Le solde du wallet ne peut pas dépasser ${plafond} FCFA (solde maximal / plafond).`,
      );
    }
    await client.wallet.update({
      where: { id: params.walletId },
      data: {
        balance: { increment: amount },
      },
    });
    return client.walletTransaction.create({
      data: {
        walletId: params.walletId,
        type: params.type,
        amount,
        prestationId: params.prestationId,
        abonnementId: params.abonnementId,
        offreId: params.offreId,
        createdByUserId: params.createdByUserId,
        meta: params.meta,
      },
    });
  }

  /**
   * Plateforme : taux × somme des prestations. Prestataire : le reste.
   * Sans opts, le brut est entièrement le montant du travail.
   * `opts.rate` / `opts.serviceCommissionRate` : override métier, sinon taux global.
   */
  splitPrestationAmount(
    gross: number,
    opts?: {
      baseWorkFcfa?: number;
      rate?: number;
      serviceCommissionRate?: unknown;
    },
  ) {
    const rate =
      opts?.rate != null && Number.isFinite(opts.rate)
        ? Math.min(1, Math.max(0, opts.rate))
        : this.commission.resolveRate(opts?.serviceCommissionRate);
    const baseWork =
      opts != null &&
      opts.baseWorkFcfa != null &&
      Number.isFinite(opts.baseWorkFcfa)
        ? Math.max(0, opts.baseWorkFcfa)
        : Math.max(0, gross);
    let fee = computePlatformTakePrestationFcfa(baseWork, rate);
    if (fee > gross) {
      fee = Math.round(gross * 100) / 100;
    }
    const net = Math.round((gross - fee) * 100) / 100;
    return { gross, fee, net, rate };
  }

  /** Débit du wallet général (retrait opérateur). Enregistre une écriture `RETRAIT_PLATEFORME`. */
  async debitGeneralWallet(params: {
    amount: number;
    meta?: Record<string, unknown>;
    createdByUserId?: string;
    tx?: any;
    /** Type d’écriture (défaut : retrait plateforme admin). */
    type?: TransactionType;
  }) {
    const client = params.tx ?? this.prisma;
    const amount = Math.round(Number(params.amount) * 100) / 100;
    if (!(amount > 0) || Number.isNaN(amount)) {
      throw new BadRequestException("Montant de retrait invalide");
    }
    const type =
      params.type ?? TransactionType.RETRAIT_PLATEFORME;
    const general = await this.ensureGeneralWallet(client);
    const walletRow = await client.wallet.findUnique({
      where: { id: general.id },
      select: { balance: true },
    });
    if (!walletRow) {
      throw new BadRequestException("Wallet général introuvable");
    }
    const bal = Number(walletRow.balance);
    if (amount > bal) {
      throw new BadRequestException("Solde Mille Services insuffisant");
    }
    await client.wallet.update({
      where: { id: general.id },
      data: { balance: { decrement: amount } },
    });
    return client.walletTransaction.create({
      data: {
        walletId: general.id,
        type,
        amount,
        meta: (params.meta ?? {}) as object,
        createdByUserId: params.createdByUserId ?? null,
      },
    });
  }

  /**
   * Retrait prestataire : débit wallet prestataire + débit miroir wallet général
   * (le général accumule tout l’argent encore dans le système).
   */
  async debitPrestataireAndGeneral(params: {
    prestataireId: string;
    amount: number;
    meta?: Record<string, unknown>;
    createdByUserId?: string;
    tx?: any;
  }) {
    const client = params.tx ?? this.prisma;
    const amount = Math.round(Number(params.amount) * 100) / 100;
    if (!(amount > 0) || Number.isNaN(amount)) {
      throw new BadRequestException("Montant de retrait invalide");
    }

    const prestWallet = await this.ensurePrestataireWallet(
      params.prestataireId,
      client,
    );
    const prestRow = await client.wallet.findUnique({
      where: { id: prestWallet.id },
      select: { balance: true },
    });
    if (!prestRow) {
      throw new BadRequestException("Wallet prestataire introuvable");
    }
    if (amount > Number(prestRow.balance)) {
      throw new BadRequestException(
        "Solde insuffisant pour valider ce montant",
      );
    }

    await client.wallet.update({
      where: { id: prestWallet.id },
      data: { balance: { decrement: amount } },
    });

    await this.debitGeneralWallet({
      tx: client,
      amount,
      createdByUserId: params.createdByUserId,
      type: TransactionType.RETRAIT_PRESTATAIRE,
      meta: {
        ...(params.meta ?? {}),
        prestataireId: params.prestataireId,
      },
    });

    return { amount };
  }
}
