import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import {
  Prisma,
  StatutFactureEntreprise,
  TransactionType,
} from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { MailService } from "../mail/mail.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { WalletsService } from "../wallets/wallets.service.js";

const TVA_RATE = 0.18;
const J10_DAYS = 10;
const MOL = [
  "Janvier",
  "Février",
  "Mars",
  "Avril",
  "Mai",
  "Juin",
  "Juillet",
  "Août",
  "Septembre",
  "Octobre",
  "Novembre",
  "Décembre",
];

export type EntrepriseBillingSnapshot = {
  servicesSuspended: boolean;
  /** Facture ouverte (impayée) : bloque la création de demandes. */
  paymentRequired: boolean;
  canCreateDemandes: boolean;
  dateFin: string | null;
  daysLeft: number | null;
  showRenewalBanner: boolean;
  bannerMessage: string | null;
  bannerTone: "warning" | "danger" | null;
  openFactures: number;
  overdueFactures: number;
  montantDu: number;
  montantPaye: number;
  paiementsCount: number;
};

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function endOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

function periodKeyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function periodLabelOf(d: Date): string {
  return `${MOL[d.getMonth()]} ${d.getFullYear()}`;
}

function daysBetween(from: Date, to: Date): number {
  const a = startOfDay(from).getTime();
  const b = startOfDay(to).getTime();
  return Math.round((b - a) / 86_400_000);
}

@Injectable()
export class EntreprisesBillingService {
  private readonly logger = new Logger(EntreprisesBillingService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly notifications: NotificationsService,
    private readonly wallets: WalletsService,
  ) {}

  /** Cron quotidien : factures du mois, J-10, retards → suspension. */
  @Cron(CronExpression.EVERY_HOUR)
  async handleCron() {
    if (this.running) return;
    this.running = true;
    try {
      const result = await this.runBillingPass();
      if (
        result.invoicesCreated ||
        result.remindersSent ||
        result.suspended ||
        result.markedLate
      ) {
        this.logger.log(
          `Billing pass: invoices=+${result.invoicesCreated} late=${result.markedLate} j10=${result.remindersSent} suspended=${result.suspended}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Échec billing entreprises: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  async runBillingPass() {
    const entreprises = await this.prisma.entreprise.findMany({
      where: { actif: true },
      include: { offre: true },
    });
    let invoicesCreated = 0;
    let remindersSent = 0;
    let suspended = 0;
    let markedLate = 0;

    for (const e of entreprises) {
      const snap = await this.syncEntrepriseBilling(e.id);
      if (snap?.invoiceCreated) invoicesCreated += 1;
      if (snap?.reminderSent) remindersSent += 1;
      if (snap?.newlySuspended) suspended += 1;
      if (snap?.markedLate) markedLate += snap.markedLate;
    }

    return { invoicesCreated, remindersSent, suspended, markedLate };
  }

  /**
   * Assure dateFin, facture du mois, retards, alerte J-10 et suspension.
   * Appelé aussi depuis getMonEspace pour un état à jour sans attendre le cron.
   */
  async syncEntrepriseBilling(entrepriseId: string): Promise<{
    invoiceCreated: boolean;
    reminderSent: boolean;
    newlySuspended: boolean;
    markedLate: number;
  } | null> {
    const e = await this.prisma.entreprise.findUnique({
      where: { id: entrepriseId },
      include: { offre: true },
    });
    if (!e || !e.actif) return null;

    const today = startOfDay(new Date());
    let invoiceCreated = false;
    let reminderSent = false;
    let newlySuspended = false;
    let markedLate = 0;

    // Période d’abonnement mensuelle
    let dateFin = e.dateFin ? startOfDay(e.dateFin) : null;
    if (!dateFin) {
      const debut = e.dateDebut ? startOfDay(e.dateDebut) : today;
      dateFin = endOfMonth(debut);
      await this.prisma.entreprise.update({
        where: { id: e.id },
        data: {
          dateDebut: e.dateDebut ?? debut,
          dateFin,
        },
      });
    }

    // Facture du mois courant (si offre tarifée)
    const priceHt =
      e.prixConvenuHt != null
        ? Number(e.prixConvenuHt)
        : e.offre?.price != null
          ? Number(e.offre.price)
          : null;
    if (priceHt != null && priceHt > 0) {
      const created = await this.ensureMonthInvoice(e.id, today, priceHt);
      if (created) invoiceCreated = true;
    }

    // Marquer retards
    const late = await this.prisma.factureEntreprise.updateMany({
      where: {
        entrepriseId: e.id,
        dueAt: { lt: today },
        statut: {
          in: [
            StatutFactureEntreprise.EN_ATTENTE,
            StatutFactureEntreprise.PARTIELLE,
          ],
        },
      },
      data: { statut: StatutFactureEntreprise.EN_RETARD },
    });
    markedLate = late.count;

    const overdue = await this.prisma.factureEntreprise.count({
      where: {
        entrepriseId: e.id,
        statut: {
          in: [
            StatutFactureEntreprise.EN_RETARD,
            StatutFactureEntreprise.EN_ATTENTE,
            StatutFactureEntreprise.PARTIELLE,
          ],
        },
        dueAt: { lt: today },
      },
    });

    // Suspension si échéance dépassée et facture ouverte
    if (overdue > 0 && !e.servicesSuspended) {
      await this.prisma.entreprise.update({
        where: { id: e.id },
        data: { servicesSuspended: true },
      });
      newlySuspended = true;
      await this.notifySuspended(e);
    } else if (overdue === 0 && e.servicesSuspended) {
      // Ne pas auto-lever ici sans paiement : leverage via markFacturePaid
    }

    // Alerte J-10 (fin d’abonnement)
    const daysLeft = daysBetween(today, dateFin);
    if (daysLeft >= 0 && daysLeft <= J10_DAYS) {
      const already =
        e.remindedJ10At &&
        periodKeyOf(startOfDay(e.remindedJ10At)) === periodKeyOf(dateFin);
      if (!already) {
        reminderSent = await this.sendJ10Reminder(e.id);
      }
    }

    return { invoiceCreated, reminderSent, newlySuspended, markedLate };
  }

  async ensureMonthInvoice(
    entrepriseId: string,
    refDate: Date,
    priceHt: number,
  ): Promise<boolean> {
    const key = periodKeyOf(refDate);
    const existing = await this.prisma.factureEntreprise.findUnique({
      where: {
        entrepriseId_periodKey: { entrepriseId, periodKey: key },
      },
    });
    if (existing) return false;

    const issuedAt = new Date(refDate.getFullYear(), refDate.getMonth(), 1);
    const dueAt = endOfMonth(refDate);
    const amountHt = Math.round(priceHt);
    const amountTva = Math.round(amountHt * TVA_RATE);
    const amountTtc = amountHt + amountTva;
    const reference = `FAC-${key.replace("-", "")}`;

    try {
      await this.prisma.factureEntreprise.create({
        data: {
          entrepriseId,
          reference,
          periodKey: key,
          periodLabel: periodLabelOf(refDate),
          issuedAt,
          dueAt,
          amountHt,
          amountTva,
          amountTtc,
          amountPaid: 0,
          statut: StatutFactureEntreprise.EN_ATTENTE,
        },
      });
      return true;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        return false;
      }
      throw err;
    }
  }

  async getBillingSnapshot(entrepriseId: string): Promise<EntrepriseBillingSnapshot> {
    await this.syncEntrepriseBilling(entrepriseId);

    const e = await this.prisma.entreprise.findUniqueOrThrow({
      where: { id: entrepriseId },
    });
    const today = startOfDay(new Date());
    const dateFin = e.dateFin ? startOfDay(e.dateFin) : null;
    const daysLeft = dateFin ? daysBetween(today, dateFin) : null;

    const factures = await this.prisma.factureEntreprise.findMany({
      where: {
        entrepriseId,
        statut: { not: StatutFactureEntreprise.ANNULEE },
      },
    });

    const open = factures.filter(
      (f) =>
        f.statut === StatutFactureEntreprise.EN_ATTENTE ||
        f.statut === StatutFactureEntreprise.PARTIELLE ||
        f.statut === StatutFactureEntreprise.EN_RETARD,
    );
    const overdue = open.filter((f) => startOfDay(f.dueAt) < today);
    const montantDu = open.reduce(
      (sum, f) => sum + Math.max(0, Number(f.amountTtc) - Number(f.amountPaid)),
      0,
    );
    const paiementsAgg = await this.prisma.paiementEntreprise.aggregate({
      where: { entrepriseId },
      _sum: { amount: true },
      _count: true,
    });
    const montantPaye = Number(paiementsAgg._sum.amount ?? 0);
    const paiementsCount = paiementsAgg._count;

    // Plus d’impayé → lever la suspension et masquer la bannière
    let servicesSuspended = e.servicesSuspended;
    if (open.length === 0 && servicesSuspended) {
      await this.prisma.entreprise.update({
        where: { id: e.id },
        data: { servicesSuspended: false },
      });
      servicesSuspended = false;
    }

    const paymentRequired = open.length > 0;
    const canCreateDemandes = !paymentRequired && !servicesSuspended;

    let showRenewalBanner = false;
    let bannerMessage: string | null = null;
    let bannerTone: "warning" | "danger" | null = null;

    if (paymentRequired) {
      showRenewalBanner = true;
      bannerTone = "danger";
      bannerMessage =
        servicesSuspended || overdue.length > 0
          ? "Abonnement impayé — vos services sont suspendus. Réglez votre facture pour réactiver les demandes."
          : "Payer votre abonnement pour commencer à utiliser nos services. Votre facture est disponible dans Facturation.";
    } else if (daysLeft != null && daysLeft >= 0 && daysLeft <= J10_DAYS) {
      showRenewalBanner = true;
      bannerTone = "danger";
      bannerMessage =
        daysLeft === 0
          ? "Dernier jour de votre abonnement — payez votre facture pour éviter la suspension des services."
          : `Votre abonnement se termine dans ${daysLeft} jour${daysLeft > 1 ? "s" : ""} — payez votre facture mensuelle pour continuer sans interruption.`;
    }

    return {
      servicesSuspended,
      paymentRequired,
      canCreateDemandes,
      dateFin: dateFin?.toISOString() ?? null,
      daysLeft,
      showRenewalBanner,
      bannerMessage,
      bannerTone,
      openFactures: open.length,
      overdueFactures: overdue.length,
      montantDu: Math.round(montantDu),
      montantPaye: Math.round(montantPaye),
      paiementsCount,
    };
  }

  async listFactures(entrepriseId: string) {
    await this.syncEntrepriseBilling(entrepriseId);
    const rows = await this.prisma.factureEntreprise.findMany({
      where: { entrepriseId },
      orderBy: { issuedAt: "desc" },
    });
    return rows.map((f) => this.mapFacture(f));
  }

  async listPaiements(entrepriseId: string) {
    const rows = await this.prisma.paiementEntreprise.findMany({
      where: { entrepriseId },
      orderBy: { paidAt: "desc" },
      include: { facture: { select: { reference: true } } },
    });
    return rows.map((p) => ({
      id: p.id,
      date: p.paidAt.toISOString().slice(0, 10),
      inv: p.facture.reference,
      method: p.method,
      amt: Math.round(Number(p.amount)),
      ref: p.reference,
    }));
  }

  mapFacture(f: {
    id: string;
    reference: string;
    periodKey: string;
    periodLabel: string;
    issuedAt: Date;
    dueAt: Date;
    amountHt: Prisma.Decimal | number;
    amountTva: Prisma.Decimal | number;
    amountTtc: Prisma.Decimal | number;
    amountPaid: Prisma.Decimal | number;
    statut: StatutFactureEntreprise;
  }) {
    const ttc = Number(f.amountTtc);
    const paid = Number(f.amountPaid);
    return {
      id: f.id,
      reference: f.reference,
      periodKey: f.periodKey,
      periodLabel: f.periodLabel,
      issuedAt: f.issuedAt.toISOString().slice(0, 10),
      dueAt: f.dueAt.toISOString().slice(0, 10),
      amountHt: Math.round(Number(f.amountHt)),
      amountTva: Math.round(Number(f.amountTva)),
      amountTtc: Math.round(ttc),
      amountPaid: Math.round(paid),
      resteAPayer: Math.max(0, Math.round(ttc - paid)),
      statut: f.statut,
    };
  }

  async getFactureForEntreprise(entrepriseId: string, factureIdOrRef: string) {
    const t = factureIdOrRef.trim();
    return this.prisma.factureEntreprise.findFirst({
      where: {
        entrepriseId,
        OR: [{ id: t }, { reference: t }],
      },
    });
  }

  /** Enregistre un paiement (Stripe / manuel) et lève la suspension si plus d’impayés. */
  async markFacturePaid(
    entrepriseId: string,
    factureIdOrRef: string,
    amountFcfa: number,
    opts?: { method?: string; reference?: string; paidAt?: Date },
  ) {
    const facture = await this.getFactureForEntreprise(
      entrepriseId,
      factureIdOrRef,
    );
    if (!facture) return null;

    const amt = Math.round(amountFcfa);
    if (amt <= 0) return this.mapFacture(facture);

    const paid = Math.min(
      Number(facture.amountTtc),
      Number(facture.amountPaid) + amt,
    );
    const fullyPaid = paid >= Number(facture.amountTtc) - 0.5;
    const method = (opts?.method ?? "Virement bancaire (Stripe)").trim();
    const reference =
      opts?.reference?.trim() ||
      `PAY-${new Date().toISOString().slice(0, 10).replace(/-/g, "").slice(2)}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
    const paidAt = opts?.paidAt ?? startOfDay(new Date());

    const existingPay = await this.prisma.paiementEntreprise.findUnique({
      where: { reference },
    });
    if (!existingPay) {
      await this.prisma.$transaction(async (tx) => {
        const paiement = await tx.paiementEntreprise.create({
          data: {
            entrepriseId,
            factureId: facture.id,
            amount: amt,
            method,
            reference,
            paidAt,
          },
        });
        const generalWallet = await this.wallets.ensureGeneralWallet(tx);
        await this.wallets.creditWallet({
          tx,
          walletId: generalWallet.id,
          amount: amt,
          type: TransactionType.ABONNEMENT,
          meta: {
            source: "entreprise",
            entrepriseId,
            factureId: facture.id,
            paiementId: paiement.id,
            reference,
            method,
          },
        });
      });
    }

    const updated = await this.prisma.factureEntreprise.update({
      where: { id: facture.id },
      data: {
        amountPaid: paid,
        statut: fullyPaid
          ? StatutFactureEntreprise.PAYEE
          : StatutFactureEntreprise.PARTIELLE,
      },
    });

    if (fullyPaid) {
      const e = await this.prisma.entreprise.findUniqueOrThrow({
        where: { id: entrepriseId },
      });
      const base = e.dateFin ? startOfDay(e.dateFin) : startOfDay(new Date());
      const nextStart = new Date(base.getFullYear(), base.getMonth() + 1, 1);
      const nextFin = endOfMonth(nextStart);
      await this.prisma.entreprise.update({
        where: { id: entrepriseId },
        data: {
          dateFin: nextFin,
          remindedJ10At: null,
        },
      });
    }

    const stillOpen = await this.prisma.factureEntreprise.count({
      where: {
        entrepriseId,
        statut: {
          in: [
            StatutFactureEntreprise.EN_RETARD,
            StatutFactureEntreprise.EN_ATTENTE,
            StatutFactureEntreprise.PARTIELLE,
          ],
        },
      },
    });
    if (stillOpen === 0) {
      await this.prisma.entreprise.update({
        where: { id: entrepriseId },
        data: { servicesSuspended: false },
      });
    }

    return this.mapFacture(updated);
  }

  private async sendJ10Reminder(entrepriseId: string): Promise<boolean> {
    const e = await this.prisma.entreprise.findUnique({
      where: { id: entrepriseId },
      include: { offre: true, user: { select: { id: true, email: true } } },
    });
    if (!e?.dateFin) return false;

    const today = startOfDay(new Date());
    const dateFin = startOfDay(e.dateFin);
    const daysLeft = daysBetween(today, dateFin);
    if (daysLeft < 0 || daysLeft > J10_DAYS) return false;

    const openFacture = await this.prisma.factureEntreprise.findFirst({
      where: {
        entrepriseId: e.id,
        statut: {
          in: [
            StatutFactureEntreprise.EN_ATTENTE,
            StatutFactureEntreprise.PARTIELLE,
            StatutFactureEntreprise.EN_RETARD,
          ],
        },
      },
      orderBy: { dueAt: "asc" },
    });

    const to =
      e.user.email?.trim() || e.emailContact?.trim() || "";
    const dateFinLabel = dateFin.toLocaleDateString("fr-FR", {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    const offreName = e.offre?.name
      ? e.offre.name.startsWith("Offre")
        ? e.offre.name
        : `Offre ${e.offre.name}`
      : "votre offre";

    if (to) {
      await this.mail.sendAbonnementFinProche({
        to,
        representant: e.representant || "",
        entrepriseNom: e.nom,
        offreName,
        dateFinLabel,
        daysLeft,
        factureReference: openFacture?.reference ?? null,
        amountTtc: openFacture ? Number(openFacture.amountTtc) : null,
        espaceSlug: e.slug,
      });
    }

    await this.notifications.sendToUser(e.userId, {
      title: `Abonnement : plus que ${daysLeft} jour${daysLeft > 1 ? "s" : ""}`,
      body: `Réglez votre facture avant le ${dateFinLabel} pour éviter la suspension des services.`,
      type: "entreprise_abonnement_j10",
      data: {
        kind: "entreprise_abonnement_j10",
        entrepriseId: e.id,
        daysLeft: String(daysLeft),
        facture: openFacture?.reference ?? "",
      },
    });

    await this.prisma.entreprise.update({
      where: { id: e.id },
      data: { remindedJ10At: new Date() },
    });

    this.logger.log(
      `J-10 abonnement envoyé entreprise=${e.id} daysLeft=${daysLeft}`,
    );
    return true;
  }

  private async notifySuspended(e: {
    id: string;
    userId: string;
    nom: string;
    slug: string;
    representant: string | null;
    emailContact: string | null;
    user?: { email: string };
  }) {
    // Reload email if needed
    const user =
      e.user ??
      (await this.prisma.user.findUnique({
        where: { id: e.userId },
        select: { email: true },
      }));
    const to = user?.email?.trim() || e.emailContact?.trim() || "";
    await this.notifications.sendToUser(e.userId, {
      title: "Services suspendus",
      body: "Votre abonnement est impayé. Les nouvelles demandes sont bloquées jusqu’au règlement.",
      type: "entreprise_services_suspendus",
      data: { kind: "entreprise_services_suspendus", entrepriseId: e.id },
    });
    if (to) {
      await this.mail.sendAbonnementFinProche({
        to,
        representant: e.representant || "",
        entrepriseNom: e.nom,
        offreName: "votre offre",
        dateFinLabel: "échéance dépassée",
        daysLeft: 0,
        espaceSlug: e.slug,
      });
    }
  }
}
