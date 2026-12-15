import {
  Injectable,
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  ForbiddenException,
  Inject,
  forwardRef,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  Prisma,
  StatutAbonnement,
  TransactionType,
} from "../../generated/prisma/client.js";
import { WalletsService } from "../wallets/wallets.service.js";
import { SamirPayService } from "../samirpay/samirpay.service.js";
import type { SoftPayAbonnementDto } from "./dto/softpay-abonnement.dto.js";
import { collapseDuplicateNameTokens } from "../common/display-name.util.js";
import { arePrestataireOffresEnabled } from "../config/require-jwt-secret.js";
import { TouchpayService } from "../touchpay/touchpay.service.js";
import { PaydunyaService } from "../paydunya/paydunya.service.js";
import { paydunyaIpnCallbackUrl } from "../paydunya/paydunya-callback.util.js";
import type { PaydunyaSoftPayResponse } from "../paydunya/paydunya-softpay.types.js";
import { resolvePaymentProvider } from "../config/payment-provider.js";

@Injectable()
export class AbonnementsService {
  private readonly logger = new Logger(AbonnementsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallets: WalletsService,
    @Inject(forwardRef(() => SamirPayService))
    private readonly samirpay: SamirPayService,
    @Inject(forwardRef(() => TouchpayService))
    private readonly touchpay: TouchpayService,
    private readonly paydunya: PaydunyaService,
  ) {}

  /** Prestataire de paiement actif (PAYMENT_PROVIDER ou premier configuré). */
  private activePaymentProvider() {
    return resolvePaymentProvider({
      paydunya: this.paydunya.isConfigured(),
      touchpay: this.touchpay.isConfigured(),
      samirpay: this.samirpay.isConfigured(),
    });
  }

  /**
   * Liste des offres d'abonnement actives (pour la souscription prestataire).
   */
  async getOffres() {
    const offres = await this.prisma.offre.findMany({
      where: { actif: true },
      orderBy: [{ ordre: "asc" }, { prix: "asc" }],
      select: {
        id: true,
        code: true,
        libelle: true,
        description: true,
        prix: true,
        dureeMois: true,
        ordre: true,
      },
    });
    return offres.map((o) => ({
      ...o,
      prix: o.prix != null ? Number(o.prix) : 0,
    }));
  }

  /**
   * Retourne l'abonnement actif du prestataire connecté, ou null.
   */
  async getAbonnementCourant(userId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const abo = await this.prisma.abonnement.findFirst({
      where: {
        prestataireId: prestataire.id,
        statut: StatutAbonnement.ACTIF,
        dateFin: { gte: new Date() },
      },
      include: {
        offre: {
          select: {
            id: true,
            code: true,
            libelle: true,
            prix: true,
            dureeMois: true,
          },
        },
      },
      orderBy: { dateFin: "desc" },
    });

    if (!abo) return null;

    return {
      id: abo.id,
      dateDebut: abo.dateDebut,
      dateFin: abo.dateFin,
      statut: abo.statut,
      offre: {
        ...abo.offre,
        prix: abo.offre.prix != null ? Number(abo.offre.prix) : 0,
      },
    };
  }

  /** Refuse l'accès métier prestataire si aucun abonnement actif. */
  async assertPrestataireHasActiveAbonnement(userId: string): Promise<void> {
    const abo = await this.getAbonnementCourant(userId);
    if (!abo) {
      throw new ForbiddenException(
        "Votre abonnement a expiré. Veuillez le renouveler pour accéder à cette fonctionnalité.",
      );
    }
  }

  /**
   * Vrai si le prestataire de paiement a confirmé le paiement pour ce token (transaction ABONNEMENT liée au prestataire).
   */
  async isPaydunyaInvoicePaidForPrestataire(
    userId: string,
    invoiceToken: string,
  ): Promise<{ paid: boolean; abonnement?: Awaited<ReturnType<typeof this.getAbonnementCourant>> }> {
    const token = invoiceToken?.trim();
    if (!token) {
      return { paid: false };
    }
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      return { paid: false };
    }
    const intent = await this.samirpay.findIntent(token);
    const keys = Array.from(
      new Set(
        [token, intent?.orderId, intent?.transactionId].filter(
          (v): v is string => typeof v === "string" && v.length > 0,
        ),
      ),
    );
    const row = await this.prisma.walletTransaction.findFirst({
      where: {
        type: TransactionType.ABONNEMENT,
        OR: keys.flatMap((k) => [
          { meta: { path: ["samirOrderId"], equals: k } },
          { meta: { path: ["paydunyaInvoiceToken"], equals: k } },
        ]),
        abonnement: { prestataireId: prestataire.id },
      },
      select: { id: true },
    });
    if (!row) {
      return this.syncPaydunyaAbonnementFromConfirm(userId, token);
    }
    const abonnement = await this.getAbonnementCourant(userId);
    return { paid: true, abonnement: abonnement ?? undefined };
  }

  /**
   * Interroge le prestataire de paiement puis active l’abonnement si le paiement est confirmé.
   */
  async syncPaydunyaAbonnementFromConfirm(
    userId: string,
    invoiceToken: string,
  ): Promise<{ paid: boolean; abonnement?: Awaited<ReturnType<typeof this.getAbonnementCourant>>; error?: string }> {
    const token = invoiceToken?.trim();
    if (!token) {
      return { paid: false, error: "missing_token" };
    }
    const intent =
      (await this.touchpay.findIntent(token)) ||
      (await this.samirpay.findIntent(token));
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (!intent && this.paydunya.isConfigured()) {
      return this.syncPaydunyaInvoiceAbonnement(userId, token);
    }
    if (!intent || intent.kind !== "abonnement" || !meta) {
      return { paid: false, error: "payment_not_found" };
    }
    const offreId = String(meta["offreId"] ?? "").trim();
    const prestataireId = String(meta["prestataireId"] ?? "").trim();
    const customUserId = String(meta["userId"] ?? "").trim();
    if (!offreId || !prestataireId || customUserId !== userId) {
      return { paid: false, error: "invalid_intent" };
    }

    if (String(meta.provider ?? "") === "touchpay") {
      if (meta.status !== "paid") {
        return { paid: false, error: "status_pending" };
      }
      const r = await this.finalizeFromPaydunyaIpn({
        offreId,
        prestataireId,
        userId: customUserId,
        paidAmount: intent.amountFcfa,
        invoiceToken: intent.orderId,
        provider: "touchpay",
      });
      if (!r.ok) {
        return { paid: false, error: "error" in r ? String(r.error) : "finalize_failed" };
      }
      const abonnement = await this.getAbonnementCourant(userId);
      return { paid: true, abonnement: abonnement ?? undefined };
    }

    const status = await this.samirpay.getPaymentStatus(
      intent.transactionId || intent.orderId,
    );
    if (status.state !== "paid") {
      return { paid: false, error: `status_${status.state}` };
    }
    const paidAmount = status.amountFcfa ?? intent.amountFcfa;
    if (Math.abs(paidAmount - intent.amountFcfa) > 1) {
      return { paid: false, error: "amount_mismatch" };
    }
    const r = await this.finalizeFromPaydunyaIpn({
      offreId,
      prestataireId,
      userId: customUserId,
      paidAmount,
      invoiceToken: intent.orderId,
    });
    if (!r.ok) {
      return { paid: false, error: "error" in r ? String(r.error) : "finalize_failed" };
    }
    const abonnement = await this.getAbonnementCourant(userId);
    return { paid: true, abonnement: abonnement ?? undefined };
  }

  /** Repli PayDunya : confirm de la facture puis activation de l'abonnement. */
  private async syncPaydunyaInvoiceAbonnement(
    userId: string,
    token: string,
  ): Promise<{ paid: boolean; abonnement?: Awaited<ReturnType<typeof this.getAbonnementCourant>>; error?: string }> {
    const confirmed = await this.paydunya.confirmCheckoutInvoice(token);
    if (!confirmed) return { paid: false, error: "confirm_failed" };
    if (!this.paydunya.verifyIpnHash(confirmed.hash)) {
      return { paid: false, error: "invalid_hash" };
    }
    if (confirmed.status !== "completed") {
      return { paid: false, error: `status_${confirmed.status}` };
    }
    const cd = confirmed.customData ?? {};
    const offreId = String(cd["offreId"] ?? "").trim();
    const prestataireId = String(cd["prestataireId"] ?? "").trim();
    const customUserId = String(cd["userId"] ?? "").trim();
    if (!offreId || !prestataireId || customUserId !== userId) {
      return { paid: false, error: "invalid_custom_data" };
    }
    const r = await this.finalizeFromPaydunyaIpn({
      offreId,
      prestataireId,
      userId: customUserId,
      paidAmount: confirmed.totalAmount,
      invoiceToken: confirmed.invoiceToken,
      provider: "paydunya",
    });
    if (!r.ok) {
      return { paid: false, error: "error" in r ? String(r.error) : "finalize_failed" };
    }
    const abonnement = await this.getAbonnementCourant(userId);
    return { paid: true, abonnement: abonnement ?? undefined };
  }

  /**
   * Abonnement gratuit si le prestataire n'en a pas d'actif
   * (inscription, activation / vérification admin, ou rattrapage login).
   * Ne remplace pas un abonnement déjà valide.
   *
   * Tant que OFFRES_PRESTATAIRE_ENABLED=false : renouvelable (phase gratuite).
   * Quand les offres sont activées : un seul essai par prestataire.
   */
  async grantEssaiGratuit(userId: string) {
    const current = await this.getAbonnementCourant(userId).catch(() => null);
    if (current) return current;

    if (arePrestataireOffresEnabled()) {
      const alreadyHad = await this.prisma.abonnement.findFirst({
        where: {
          prestataire: { userId },
          offre: { code: "essai_gratuit" },
        },
        select: { id: true },
      });
      if (alreadyHad) return null;
    }

    const offre = await this.prisma.offre.upsert({
      where: { code: "essai_gratuit" },
      create: {
        code: "essai_gratuit",
        libelle: "Essai 1 mois offert",
        description: "Abonnement gratuit offert à l'activation",
        prix: 0,
        dureeMois: 1,
        ordre: 0,
        actif: true,
      },
      update: {
        libelle: "Essai 1 mois offert",
        description: "Abonnement gratuit offert à l'activation",
        prix: 0,
        dureeMois: 1,
        actif: true,
      },
    });

    return this.souscrire(userId, offre.id);
  }

  /**
   * Souscription à une offre : crée un nouvel abonnement et expire l'éventuel abonnement actif.
   */
  async souscrire(userId: string, offreId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const offre = await this.prisma.offre.findUnique({
      where: { id: offreId, actif: true },
    });
    if (!offre) {
      throw new BadRequestException("Offre introuvable ou inactive");
    }

    const prixFcfa = Number(offre.prix);
    if (!Number.isFinite(prixFcfa) || prixFcfa > 0) {
      throw new BadRequestException(
        "Cette offre nécessite un paiement. Utilisez le parcours de paiement en ligne.",
      );
    }
    // prixFcfa === 0 : offre gratuite (essai inscription, etc.)

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dateFin = new Date(today);
    dateFin.setMonth(dateFin.getMonth() + offre.dureeMois);

    const newAbo = await this.prisma.$transaction(async (tx) => {
      await tx.abonnement.updateMany({
        where: {
          prestataireId: prestataire.id,
          statut: StatutAbonnement.ACTIF,
        },
        data: { statut: StatutAbonnement.EXPIRE },
      });

      const created = await tx.abonnement.create({
        data: {
          prestataireId: prestataire.id,
          offreId: offre.id,
          dateDebut: today,
          dateFin,
          statut: StatutAbonnement.ACTIF,
        },
      });

      return created;
    });

    // Retourner l'abonnement courant (avec offre)
    return this.getAbonnementCourant(userId);
  }

  /**
   * Crée un encaissement abonnement (PayDunya, TouchPay ou SamirPay selon PAYMENT_PROVIDER).
   */
  async initPaydunyaCheckout(userId: string, offreId: string) {
    const provider = this.activePaymentProvider();
    if (!provider) {
      throw new ServiceUnavailableException(
        "Aucun prestataire de paiement configuré (PayDunya, TouchPay ou SamirPay).",
      );
    }
    const useTouchpay = provider === "touchpay";
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true, nom: true, telephone: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    const offre = await this.prisma.offre.findUnique({
      where: { id: offreId, actif: true },
    });
    if (!offre) {
      throw new BadRequestException("Offre introuvable ou inactive");
    }
    const amount = Math.round(Number(offre.prix));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Prix d'offre invalide pour le paiement");
    }
    const orderId = `abo_${prestataire.id}_${offre.id}_${String(Date.now())}`;

    if (provider === "paydunya") {
      const inv = await this.paydunya.createCheckoutInvoice({
        totalAmountFcfa: amount,
        description: `Abonnement ${offre.libelle} — ${prestataire.nom ?? prestataire.id}`,
        storeName: process.env.PAYDUNYA_STORE_NAME?.trim() || "Mille Services",
        callbackUrl: paydunyaIpnCallbackUrl(this.logger),
        returnUrl: process.env.PAYDUNYA_RETURN_URL?.trim() || undefined,
        cancelUrl: process.env.PAYDUNYA_CANCEL_URL?.trim() || undefined,
        customData: {
          kind: "abonnement",
          offreId: offre.id,
          prestataireId: prestataire.id,
          userId,
        },
      });
      return {
        provider: "paydunya",
        amountFcfa: amount,
        invoiceToken: inv.invoiceToken,
        checkoutUrl: inv.checkoutUrl,
        description: offre.libelle,
      };
    }

    if (useTouchpay) {
      const intent = await this.touchpay.saveIntent({
        orderId,
        kind: "abonnement",
        amountFcfa: amount,
        meta: {
          kind: "abonnement",
          offreId: offre.id,
          prestataireId: prestataire.id,
          userId,
        },
        customer: {
          email: user?.email || undefined,
          lastName: prestataire.nom,
          phone: prestataire.telephone || undefined,
          city: "Dakar",
        },
      });
      return {
        provider: "touchpay",
        amountFcfa: amount,
        invoiceToken: intent.orderId,
        checkoutUrl: intent.checkoutUrl ?? "",
        description: offre.libelle,
      };
    }

    const inv = await this.samirpay.initPayment({ amountFcfa: amount, orderId });
    await this.samirpay.saveIntent({
      orderId,
      transactionId: inv.transactionId,
      kind: "abonnement",
      amountFcfa: amount,
      checkoutUrl: inv.checkoutUrl,
      meta: {
        kind: "abonnement",
        offreId: offre.id,
        prestataireId: prestataire.id,
        userId,
      },
    });
    return {
      provider: "samirpay",
      amountFcfa: amount,
      invoiceToken: inv.publicToken,
      checkoutUrl: inv.checkoutUrl ?? "",
      description: offre.libelle,
    };
  }

  async finalizeFromTouchpay(input: {
    offreId: string;
    prestataireId: string;
    userId: string;
    paidAmount: number;
    invoiceToken: string;
  }) {
    return this.finalizeFromPaydunyaIpn({
      ...input,
      provider: "touchpay",
    });
  }

  /**
   * Renvoie le lien de paiement déjà créé (TouchPay / SamirPay). L’opérateur se choisit sur la page du prestataire.
   */
  async softPayAbonnement(userId: string, dto: SoftPayAbonnementDto) {
    if (!this.activePaymentProvider()) {
      throw new ServiceUnavailableException(
        "Aucun prestataire de paiement configuré sur le serveur",
      );
    }
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    const offre = await this.prisma.offre.findUnique({
      where: { id: dto.offreId, actif: true },
    });
    if (!offre) {
      throw new BadRequestException("Offre introuvable ou inactive");
    }
    const amount = Math.round(Number(offre.prix));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Prix d'offre invalide pour le paiement");
    }
    const invoiceToken = dto.invoiceToken.trim();
    const intent =
      (await this.touchpay.findIntent(invoiceToken)) ||
      (await this.samirpay.findIntent(invoiceToken));
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (!intent && this.paydunya.isConfigured()) {
      const dbUser = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true },
      });
      const email = (
        dto.email?.trim() ||
        dbUser?.email ||
        "prestataire@milleservices.sn"
      ).slice(0, 200);
      const phone = dto.telephone.replace(/\s+/g, "");
      const fullName = `${dto.prenom} ${dto.nom}`.trim();
      let soft: PaydunyaSoftPayResponse;
      switch (dto.method) {
        case "orange_money_sn":
          soft = await this.paydunya.softPayOrangeMoneySenegal({
            customer_name: fullName,
            customer_email: email,
            phone_number: phone,
            invoice_token: invoiceToken,
          });
          break;
        case "free_money_sn":
          soft = await this.paydunya.softPayFreeMoneySenegal({
            customer_name: fullName,
            customer_email: email,
            phone_number: phone,
            payment_token: invoiceToken,
          });
          break;
        case "wave_sn":
          soft = await this.paydunya.softPayWaveSenegal({
            wave_senegal_fullName: fullName,
            wave_senegal_email: email,
            wave_senegal_phone: phone,
            wave_senegal_payment_token: invoiceToken,
          });
          break;
        default:
          throw new BadRequestException("Moyen de paiement inconnu");
      }
      if (!soft.success) {
        throw new BadRequestException(
          typeof soft.message === "string" && soft.message.trim()
            ? soft.message
            : "Paiement mobile refusé par PayDunya",
        );
      }
      return {
        amountFcfa: amount,
        invoiceToken,
        description: offre.libelle,
        provider: "paydunya",
        softPay: {
          url: soft.url,
          other_url: soft.other_url,
          return_url: soft.return_url,
          message: soft.message,
          fees: soft.fees,
          currency: soft.currency,
        },
      };
    }
    if (
      !intent ||
      intent.kind !== "abonnement" ||
      meta?.offreId !== offre.id ||
      meta?.userId !== userId
    ) {
      throw new BadRequestException(
        "Paiement introuvable. Relancez le paiement.",
      );
    }
    const url = intent.checkoutUrl?.trim() || undefined;
    this.logger.log(
      `Abonnement lien de paiement offreId=${dto.offreId} method=${dto.method} url=${url ? "yes" : "no"}`,
    );
    return {
      amountFcfa: amount,
      invoiceToken,
      description: offre.libelle,
      softPay: {
        url,
        message: url
          ? "Ouvrez la page de paiement pour valider."
          : "Paiement initié. Validez-le dans votre application mobile money.",
      },
    };
  }

  /**
   * Active l’abonnement après IPN PayDunya (idempotent par `invoiceToken`).
   */
  async finalizeFromPaydunyaIpn(input: {
    offreId: string;
    prestataireId: string;
    userId: string;
    paidAmount: number;
    invoiceToken: string;
    /** paydunya | touchpay | samirpay (défaut : samirpay) */
    provider?: "paydunya" | "touchpay" | "samirpay";
  }) {
    const dup = await this.prisma.walletTransaction.findFirst({
      where: {
        type: TransactionType.ABONNEMENT,
        meta: {
          path: ["paydunyaInvoiceToken"],
          equals: input.invoiceToken,
        },
      },
    });
    if (dup) {
      return { ok: true as const, alreadyProcessed: true as const };
    }

    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: input.prestataireId },
      select: { id: true, userId: true },
    });
    if (!prestataire || prestataire.userId !== input.userId) {
      return { ok: false as const, error: "prestataire_mismatch" as const };
    }

    const offre = await this.prisma.offre.findUnique({
      where: { id: input.offreId, actif: true },
    });
    if (!offre) {
      return { ok: false as const, error: "offre_not_found" as const };
    }

    const expected = Math.round(Number(offre.prix));
    const paid = Math.round(input.paidAmount);
    if (Math.abs(paid - expected) > 1) {
      return { ok: false as const, error: "amount_mismatch" as const };
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dateFin = new Date(today);
    dateFin.setMonth(dateFin.getMonth() + offre.dureeMois);

    await this.prisma.$transaction(async (tx) => {
      await tx.abonnement.updateMany({
        where: {
          prestataireId: prestataire.id,
          statut: StatutAbonnement.ACTIF,
        },
        data: { statut: StatutAbonnement.EXPIRE },
      });

      const created = await tx.abonnement.create({
        data: {
          prestataireId: prestataire.id,
          offreId: offre.id,
          dateDebut: today,
          dateFin,
          statut: StatutAbonnement.ACTIF,
        },
      });

      const generalWallet = await this.wallets.ensureGeneralWallet(tx);
      await this.wallets.creditWallet({
        tx,
        walletId: generalWallet.id,
        amount: Number(offre.prix),
        type: TransactionType.ABONNEMENT,
        abonnementId: created.id,
        offreId: offre.id,
        createdByUserId: input.userId,
        meta: {
          prestataireId: prestataire.id,
          provider: input.provider ?? "samirpay",
          samirOrderId: input.invoiceToken,
          paydunyaInvoiceToken: input.invoiceToken,
        },
      });
    });

    return { ok: true as const };
  }

  /** Statut affiché admin : ACTIF si statut DB actif et date de fin non dépassée. */
  resolveStatutAffichage(abo: {
    statut: StatutAbonnement;
    dateFin: Date;
  }): "ACTIF" | "EXPIRE" | "ANNULE" {
    if (abo.statut === StatutAbonnement.ANNULE) return "ANNULE";
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const fin = new Date(abo.dateFin);
    fin.setHours(0, 0, 0, 0);
    if (abo.statut === StatutAbonnement.ACTIF && fin >= today) return "ACTIF";
    return "EXPIRE";
  }

  /**
   * Liste des abonnements prestataires (back-office).
   */
  async listForAdmin(params: {
    statut?: "actif" | "expire" | "all";
    search?: string;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
    const offset = Math.max(params.offset ?? 0, 0);
    const search = params.search?.trim() ?? "";

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const where: Prisma.AbonnementWhereInput = {};
    if (search) {
      where.prestataire = {
        OR: [
          { nom: { contains: search, mode: "insensitive" } },
          { user: { email: { contains: search, mode: "insensitive" } } },
        ],
      };
    }
    if (params.statut === "actif") {
      where.statut = StatutAbonnement.ACTIF;
      where.dateFin = { gte: today };
    } else if (params.statut === "expire") {
      where.OR = [
        { statut: StatutAbonnement.EXPIRE },
        { statut: StatutAbonnement.ANNULE },
        {
          statut: StatutAbonnement.ACTIF,
          dateFin: { lt: today },
        },
      ];
    }

    const rows = await this.prisma.abonnement.findMany({
      where,
      orderBy: [{ createdAt: "desc" }],
      take: limit,
      skip: offset,
      include: {
        offre: {
          select: {
            id: true,
            code: true,
            libelle: true,
            prix: true,
            dureeMois: true,
          },
        },
        prestataire: {
          select: {
            id: true,
            nom: true,
            user: { select: { email: true } },
          },
        },
      },
    });

    const items = rows.map((abo) => {
      const statutAffichage = this.resolveStatutAffichage(abo);
      return {
        id: abo.id,
        prestataireId: abo.prestataireId,
        prestataireNom: collapseDuplicateNameTokens(abo.prestataire.nom),
        prestataireEmail: abo.prestataire.user.email,
        offreId: abo.offreId,
        offreLibelle: abo.offre.libelle,
        offreCode: abo.offre.code,
        offrePrix: Number(abo.offre.prix),
        dureeMois: abo.offre.dureeMois,
        dateDebut: abo.dateDebut.toISOString().slice(0, 10),
        dateFin: abo.dateFin.toISOString().slice(0, 10),
        statut: abo.statut,
        statutAffichage,
        createdAt: abo.createdAt.toISOString(),
      };
    });

    const allForStats = await this.prisma.abonnement.findMany({
      select: { statut: true, dateFin: true },
    });
    let actifs = 0;
    let expires = 0;
    for (const a of allForStats) {
      const aff = this.resolveStatutAffichage(a);
      if (aff === "ACTIF") actifs += 1;
      else if (aff === "EXPIRE") expires += 1;
    }

    const total = await this.prisma.abonnement.count({ where });

    return {
      stats: {
        total: allForStats.length,
        actifs,
        expires,
      },
      total,
      items,
    };
  }

  /**
   * Renouvellement d’abonnement par l’admin :
   *   - method = "cash"          → abonnement créé immédiatement, transaction wallet meta provider=cash.
   *   - method = "wave_sn"|"orange_money_sn" → init du prestataire actif ; l’abonnement
   *     n’est créé qu’après confirmation du statut.
   */
  async adminRenouvelerAbonnement(params: {
    prestataireId: string;
    offreId: string;
    adminUserId: string;
    method: "cash" | "wave_sn" | "orange_money_sn" | "touchpay";
    telephone?: string;
  }) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: params.prestataireId },
      select: {
        id: true,
        userId: true,
        nom: true,
      },
    });
    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }

    const offre = await this.prisma.offre.findUnique({
      where: { id: params.offreId, actif: true },
    });
    if (!offre) {
      throw new BadRequestException("Offre introuvable ou inactive");
    }

    const amount = Math.round(Number(offre.prix));
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Prix d'offre invalide");
    }

    if (params.method === "cash") {
      return this.adminCreateAbonnementCash({
        prestataireId: prestataire.id,
        offre,
        adminUserId: params.adminUserId,
      });
    }

    if (params.method === "touchpay" || this.activePaymentProvider() === "touchpay") {
      if (!this.touchpay.isConfigured()) {
        throw new ServiceUnavailableException("TouchPay non configuré sur le serveur");
      }
      const adminPrest = await this.prisma.prestataire.findUnique({
        where: { id: prestataire.id },
        select: { telephone: true, user: { select: { email: true } } },
      });
      const tpOrderId = `abo_${prestataire.id}_${offre.id}_${String(Date.now())}`;
      const tpIntent = await this.touchpay.saveIntent({
        orderId: tpOrderId,
        kind: "abonnement",
        amountFcfa: amount,
        meta: {
          kind: "abonnement",
          offreId: offre.id,
          prestataireId: prestataire.id,
          userId: prestataire.userId,
          initiatedByAdminUserId: params.adminUserId,
        },
        customer: {
          email: adminPrest?.user?.email || undefined,
          lastName: prestataire.nom ?? undefined,
          phone: adminPrest?.telephone || undefined,
          city: "Dakar",
        },
      });
      return {
        paymentStatus: "pending_payment" as const,
        method: "touchpay" as const,
        provider: "touchpay" as const,
        amountFcfa: amount,
        invoiceToken: tpIntent.orderId,
        checkoutUrl: tpIntent.checkoutUrl ?? "",
        message:
          "Paiement initié. L’abonnement sera activé uniquement après confirmation du paiement.",
      };
    }

    if (this.activePaymentProvider() === "paydunya") {
      const adminPrest = await this.prisma.prestataire.findUnique({
        where: { id: prestataire.id },
        select: { telephone: true, user: { select: { email: true } } },
      });
      const phone = (params.telephone ?? adminPrest?.telephone ?? "")
        .replace(/\s+/g, "")
        .trim();
      if (phone.length < 8) {
        throw new BadRequestException(
          "Numéro de téléphone requis pour un paiement mobile money",
        );
      }
      const pdInvoice = await this.paydunya.createCheckoutInvoice({
        totalAmountFcfa: amount,
        description: `Abonnement ${offre.libelle} — ${prestataire.nom ?? prestataire.id}`,
        storeName: process.env.PAYDUNYA_STORE_NAME?.trim() || "Mille Services",
        callbackUrl: paydunyaIpnCallbackUrl(this.logger),
        returnUrl: process.env.PAYDUNYA_RETURN_URL?.trim() || undefined,
        cancelUrl: process.env.PAYDUNYA_CANCEL_URL?.trim() || undefined,
        customData: {
          kind: "abonnement",
          offreId: offre.id,
          prestataireId: prestataire.id,
          userId: prestataire.userId,
          initiatedByAdminUserId: params.adminUserId,
        },
      });
      const fullName = prestataire.nom ?? "Prestataire";
      const email = (
        adminPrest?.user?.email || "prestataire@milleservices.sn"
      ).slice(0, 200);
      const soft: PaydunyaSoftPayResponse =
        params.method === "wave_sn"
          ? await this.paydunya.softPayWaveSenegal({
              wave_senegal_fullName: fullName,
              wave_senegal_email: email,
              wave_senegal_phone: phone,
              wave_senegal_payment_token: pdInvoice.invoiceToken,
            })
          : await this.paydunya.softPayOrangeMoneySenegal({
              customer_name: fullName,
              customer_email: email,
              phone_number: phone,
              invoice_token: pdInvoice.invoiceToken,
            });
      if (!soft.success) {
        throw new BadRequestException(
          typeof soft.message === "string" && soft.message.trim()
            ? soft.message
            : "Paiement mobile refusé par PayDunya",
        );
      }
      return {
        paymentStatus: "pending_payment" as const,
        method: params.method,
        amountFcfa: amount,
        invoiceToken: pdInvoice.invoiceToken,
        checkoutUrl: pdInvoice.checkoutUrl,
        message:
          "Paiement initié. L’abonnement sera activé uniquement après confirmation PayDunya.",
        softPay: {
          url: soft.url,
          other_url: soft.other_url,
          return_url: soft.return_url,
          message: soft.message,
          fees: soft.fees,
          currency: soft.currency,
        },
      };
    }

    if (!this.samirpay.isConfigured()) {
      throw new ServiceUnavailableException(
        "Aucun prestataire de paiement configuré sur le serveur",
      );
    }

    const orderId = `abo_${prestataire.id}_${offre.id}_${String(Date.now())}`;
    const invoice = await this.samirpay.initPayment({
      amountFcfa: amount,
      orderId,
    });
    await this.samirpay.saveIntent({
      orderId,
      transactionId: invoice.transactionId,
      kind: "abonnement",
      amountFcfa: amount,
      checkoutUrl: invoice.checkoutUrl,
      meta: {
        kind: "abonnement",
        offreId: offre.id,
        prestataireId: prestataire.id,
        userId: prestataire.userId,
        initiatedByAdminUserId: params.adminUserId,
      },
    });

    this.logger.log(
      `Admin renouvellement OK method=${params.method} prestataire=${prestataire.id} amount=${amount}`,
    );

    return {
      /** distinct de HTTP status dans l’enveloppe API */
      paymentStatus: "pending_payment" as const,
      method: params.method,
      amountFcfa: amount,
      invoiceToken: invoice.publicToken,
      checkoutUrl: invoice.checkoutUrl ?? "",
      message:
        "Paiement initié. L’abonnement sera activé uniquement après confirmation du paiement.",
      softPay: {
        url: invoice.checkoutUrl,
        message: invoice.checkoutUrl
          ? "Ouvrez la page de paiement pour valider."
          : "Paiement initié. Validez-le dans l’application mobile money.",
      },
    };
  }

  /** Admin : vérifie si le paiement est soldé le paiement (abonnement créé). */
  async adminIsInvoicePaid(prestataireId: string, invoiceToken: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: { userId: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }
    return this.isPaydunyaInvoicePaidForPrestataire(
      prestataire.userId,
      invoiceToken,
    );
  }

  /** Création immédiate d’un abonnement (paiement cash enregistré par l’admin). */
  private async adminCreateAbonnementCash(params: {
    prestataireId: string;
    offre: {
      id: string;
      code: string;
      libelle: string;
      prix: Prisma.Decimal | number;
      dureeMois: number;
    };
    adminUserId: string;
  }) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dateFin = new Date(today);
    dateFin.setMonth(dateFin.getMonth() + params.offre.dureeMois);

    const created = await this.prisma.$transaction(async (tx) => {
      await tx.abonnement.updateMany({
        where: {
          prestataireId: params.prestataireId,
          statut: StatutAbonnement.ACTIF,
        },
        data: { statut: StatutAbonnement.EXPIRE },
      });

      const abo = await tx.abonnement.create({
        data: {
          prestataireId: params.prestataireId,
          offreId: params.offre.id,
          dateDebut: today,
          dateFin,
          statut: StatutAbonnement.ACTIF,
        },
        include: {
          offre: {
            select: {
              id: true,
              code: true,
              libelle: true,
              prix: true,
              dureeMois: true,
            },
          },
        },
      });

      const generalWallet = await this.wallets.ensureGeneralWallet(tx);
      const prixFcfa = Number(params.offre.prix);
      if (prixFcfa > 0) {
        await this.wallets.creditWallet({
          tx,
          walletId: generalWallet.id,
          amount: prixFcfa,
          type: TransactionType.ABONNEMENT,
          abonnementId: abo.id,
          offreId: params.offre.id,
          createdByUserId: params.adminUserId,
          meta: {
            prestataireId: params.prestataireId,
            provider: "cash",
            recordedByAdminUserId: params.adminUserId,
          },
        });
      }

      return abo;
    });

    return {
      paymentStatus: "completed" as const,
      method: "cash" as const,
      id: created.id,
      prestataireId: created.prestataireId,
      dateDebut: created.dateDebut.toISOString().slice(0, 10),
      dateFin: created.dateFin.toISOString().slice(0, 10),
      statut: created.statut,
      statutAffichage: this.resolveStatutAffichage(created),
      offre: {
        ...created.offre,
        prix: Number(created.offre.prix),
      },
    };
  }

  /** Marque un abonnement comme expiré (admin). */
  async adminExpirerAbonnement(abonnementId: string) {
    const abo = await this.prisma.abonnement.findUnique({
      where: { id: abonnementId },
      select: { id: true, statut: true },
    });
    if (!abo) {
      throw new BadRequestException("Abonnement introuvable");
    }
    if (abo.statut === StatutAbonnement.ANNULE) {
      throw new BadRequestException("Abonnement déjà annulé");
    }

    const updated = await this.prisma.abonnement.update({
      where: { id: abonnementId },
      data: { statut: StatutAbonnement.EXPIRE },
      include: {
        offre: { select: { libelle: true } },
        prestataire: { select: { nom: true } },
      },
    });

    return {
      id: updated.id,
      statut: updated.statut,
      statutAffichage: this.resolveStatutAffichage(updated),
    };
  }
}
