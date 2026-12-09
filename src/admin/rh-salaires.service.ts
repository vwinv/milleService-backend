import {
  BadRequestException,
  Injectable,
} from "@nestjs/common";
import {
  Prisma,
  RhSalarieKind,
  TransactionType,
} from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { WalletsService } from "../wallets/wallets.service.js";

@Injectable()
export class RhSalairesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallets: WalletsService,
  ) {}

  currentPeriode(now = new Date()) {
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  }

  /** Bouton actif à partir du 5 du mois (période courante). */
  canPayToday(now = new Date()) {
    return now.getDate() >= 5;
  }

  private periodeLabel(periode: string) {
    const [ys, ms] = periode.split("-");
    const y = Number(ys);
    const m = Number(ms);
    if (!y || !m) return periode;
    const d = new Date(y, m - 1, 1);
    return d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  }

  async getStatus(periodeRaw?: string) {
    const now = new Date();
    const periode = (periodeRaw || this.currentPeriode(now)).trim();
    if (!/^\d{4}-\d{2}$/.test(periode)) {
      throw new BadRequestException("Période invalide (YYYY-MM)");
    }
    const isCurrent = periode === this.currentPeriode(now);
    const canPay = isCurrent && this.canPayToday(now);

    const [superviseurs, prestataires, paiements] = await Promise.all([
      this.prisma.superviseur.findMany({
        where: {
          actif: true,
          salaireMensuel: { gt: 0 },
        },
        orderBy: { displayName: "asc" },
        select: {
          id: true,
          displayName: true,
          telephone: true,
          email: true,
          salaireMensuel: true,
        },
      }),
      this.prisma.prestataireInterne.findMany({
        where: {
          actif: true,
          salaireMensuel: { gt: 0 },
        },
        orderBy: { displayName: "asc" },
        select: {
          id: true,
          displayName: true,
          telephone: true,
          salaireMensuel: true,
          service: { select: { libelle: true } },
        },
      }),
      this.prisma.rhSalairePaiement.findMany({
        where: { periode },
      }),
    ]);

    const paidKey = new Map(
      paiements.map((p) => [`${p.kind}:${p.subjectId}`, p] as const),
    );

    const items = [
      ...superviseurs.map((s) => {
        const montant = Number(s.salaireMensuel);
        const paid = paidKey.get(`${RhSalarieKind.SUPERVISEUR}:${s.id}`);
        return {
          kind: "SUPERVISEUR" as const,
          id: s.id,
          displayName: s.displayName,
          telephone: s.telephone,
          meta: s.email,
          montant,
          paid: Boolean(paid),
          paidAt: paid?.paidAt?.toISOString() ?? null,
        };
      }),
      ...prestataires.map((p) => {
        const montant = Number(p.salaireMensuel);
        const paid = paidKey.get(
          `${RhSalarieKind.PRESTATAIRE_INTERNE}:${p.id}`,
        );
        return {
          kind: "PRESTATAIRE_INTERNE" as const,
          id: p.id,
          displayName: p.displayName,
          telephone: p.telephone,
          meta: p.service?.libelle ?? null,
          montant,
          paid: Boolean(paid),
          paidAt: paid?.paidAt?.toISOString() ?? null,
        };
      }),
    ];

    const unpaid = items.filter((i) => !i.paid);
    const totalDue = items.reduce((s, i) => s + i.montant, 0);
    const totalPaid = items
      .filter((i) => i.paid)
      .reduce((s, i) => s + i.montant, 0);
    const totalUnpaid = unpaid.reduce((s, i) => s + i.montant, 0);

    return {
      periode,
      periodeLabel: this.periodeLabel(periode),
      dayOfMonth: now.getDate(),
      isCurrent,
      canPay,
      payUnlockDay: 5,
      items,
      unpaidCount: unpaid.length,
      paidCount: items.length - unpaid.length,
      totalDue: Math.round(totalDue),
      totalPaid: Math.round(totalPaid),
      totalUnpaid: Math.round(totalUnpaid),
    };
  }

  /**
   * Paie tous les salaires non encore réglés de la période.
   * Débite le wallet GENERAL (type SALAIRE_RH).
   */
  async payerTous(opts: {
    periode?: string;
    paidByUserId?: string | null;
    force?: boolean;
  }) {
    const now = new Date();
    const periode = (opts.periode || this.currentPeriode(now)).trim();
    const status = await this.getStatus(periode);

    if (!status.isCurrent) {
      throw new BadRequestException(
        "Seule la période en cours peut être payée depuis cet écran.",
      );
    }
    if (!status.canPay && !opts.force) {
      throw new BadRequestException(
        `Les paiements de salaires s’ouvrent à partir du ${status.payUnlockDay} du mois.`,
      );
    }

    const unpaid = status.items.filter((i) => !i.paid);
    if (!unpaid.length) {
      return {
        ok: true,
        batchPaidCount: 0,
        total: 0,
        message: "Tous les salaires de la période sont déjà payés.",
        ...status,
      };
    }

    const total = Math.round(
      unpaid.reduce((s, i) => s + i.montant, 0) * 100,
    ) / 100;

    const general = await this.wallets.ensureGeneralWallet();
    const bal = Number(
      (
        await this.prisma.wallet.findUnique({
          where: { id: general.id },
          select: { balance: true },
        })
      )?.balance ?? 0,
    );
    if (total > bal) {
      throw new BadRequestException(
        `Solde Mille Services insuffisant (${Math.round(bal)} F) pour payer ${Math.round(total)} F de salaires.`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      for (const item of unpaid) {
        const walletTx = await this.wallets.debitGeneralWallet({
          tx,
          amount: item.montant,
          type: TransactionType.SALAIRE_RH,
          createdByUserId: opts.paidByUserId ?? undefined,
          meta: {
            kind: item.kind,
            subjectId: item.id,
            displayName: item.displayName,
            periode,
            motif: "Salaire RH",
          },
        });

        await tx.rhSalairePaiement.create({
          data: {
            periode,
            kind: item.kind,
            subjectId: item.id,
            displayName: item.displayName,
            montant: new Prisma.Decimal(item.montant),
            paidAt: new Date(),
            paidByUserId: opts.paidByUserId ?? null,
            walletTransactionId: walletTx.id,
          },
        });
      }
    });

    const after = await this.getStatus(periode);
    return {
      ok: true,
      batchPaidCount: unpaid.length,
      total: Math.round(total),
      message: `${unpaid.length} salaire(s) payé(s) — ${Math.round(total)} F débités du wallet.`,
      ...after,
    };
  }

  /** Statut de paiement pour un salarié sur la période courante (listes RH). */
  async paymentMapForCurrentPeriod() {
    const periode = this.currentPeriode();
    const rows = await this.prisma.rhSalairePaiement.findMany({
      where: { periode },
      select: { kind: true, subjectId: true, paidAt: true, montant: true },
    });
    const map: Record<
      string,
      { paid: true; paidAt: string; montant: number }
    > = {};
    for (const r of rows) {
      map[`${r.kind}:${r.subjectId}`] = {
        paid: true,
        paidAt: r.paidAt.toISOString(),
        montant: Number(r.montant),
      };
    }
    return { periode, canPay: this.canPayToday(), map };
  }
}
