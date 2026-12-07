import {
  Injectable,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  Role,
  StatutPrestation,
  TransactionType,
} from "../../generated/prisma/client.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { RetentionNotificationsService } from "../notifications/retention-notifications.service.js";
import { WalletsService } from "../wallets/wallets.service.js";
import { SamirPayService } from "../samirpay/samirpay.service.js";
import { StripeService } from "../stripe/stripe.service.js";
import type { PayerPrestationDto } from "./dto/payer-prestation.dto.js";
import type { SoftPayPrestationDto } from "./dto/softpay-prestation.dto.js";
import {
  computePrestationTotalToChargeFcfa,
  sumPrestationPricesFcfa,
} from "./prestation-billing.util.js";
import { resolveHourlyTarifForPrestation } from "./service-catalog-tarif.util.js";
import { AbonnementsService } from "../abonnements/abonnements.service.js";
import { YasSmsService } from "../sms/yas-sms.service.js";
import { PointsService } from "../points/points.service.js";
import { POINT_VALUE_FCFA } from "../points/points.constants.js";

@Injectable()
export class PrestationsService {
  private readonly logger = new Logger(PrestationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly retention: RetentionNotificationsService,
    private readonly wallets: WalletsService,
    private readonly samirpay: SamirPayService,
    private readonly stripe: StripeService,
    private readonly abonnements: AbonnementsService,
    private readonly sms: YasSmsService,
    private readonly points: PointsService,
  ) {}

  /**
   * Créer une prestation (particulier choisit le prestataire).
   * Statut initial : EN_ATTENTE.
   * Le prestataire reçoit une notification push.
   */
  async create(
    particulierUserId: string,
    dto: {
      prestataireId: string;
      prestataireServiceId: string;
      offrePrestationIds?: string[];
      typeDeTache?: string;
      description?: string;
      imageUrl?: string;
      budget?: number;
      adresse?: string;
      latitude?: number;
      longitude?: number;
      codePostal?: string;
      ville?: string;
      noteParticulier?: string;
    },
  ) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true, prenom: true, nom: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: dto.prestataireId },
      include: { user: { select: { id: true } } },
    });
    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }
    if (!prestataire.actif) {
      throw new BadRequestException("Ce prestataire n'est plus actif");
    }

    const service = await this.prisma.prestataireService.findFirst({
      where: {
        id: dto.prestataireServiceId,
        prestataireId: dto.prestataireId,
        actif: true,
      },
      include: { service: true },
    });
    if (!service) {
      throw new BadRequestException(
        "Service introuvable ou inactif pour ce prestataire",
      );
    }

    const requestedOffreIds = [
      ...new Set(
        (dto.offrePrestationIds ?? [])
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    ];
    const offresActives = await this.prisma.offrePrestation.findMany({
      where: { prestataireServiceId: service.id, actif: true },
      orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
    });
    if (offresActives.length > 0 && requestedOffreIds.length === 0) {
      throw new BadRequestException(
        "Sélectionnez au moins une prestation de ce service",
      );
    }
    const offres = requestedOffreIds.length
      ? offresActives.filter((offre) => requestedOffreIds.includes(offre.id))
      : [];
    if (requestedOffreIds.length > 0 && offres.length !== requestedOffreIds.length) {
      throw new BadRequestException(
        "Une ou plusieurs prestations ne font pas partie de ce service",
      );
    }
    const labels = offres
      .map((offre) => offre.libelle.trim())
      .filter((label) => label.length > 0);
    if (
      offres.some((offre) => offre.prix == null || Number(offre.prix) <= 0)
    ) {
      throw new BadRequestException(
        "Chaque prestation sélectionnée doit avoir un prix",
      );
    }

    // Éviter les doublons (double clic / re-soumission) : même jour, même trio
    // particulier + prestataire + service, uniquement si une prestation est encore « ouverte ».
    // Une prestation PAYEE / REFUSEE / ANNULEE ne bloque pas une nouvelle demande.
    const openStatuts: StatutPrestation[] = [
      StatutPrestation.EN_ATTENTE,
      StatutPrestation.ACCEPTEE,
      StatutPrestation.EN_COURS,
      StatutPrestation.TERMINEE,
    ];
    const now = new Date();
    const startOfDay = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      0,
      0,
      0,
      0,
    );
    const endOfDay = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
      999,
    );
    const typeDeTacheValue = labels.length
      ? labels.join(", ")
      : dto.typeDeTache?.trim() || null;
    const existing = await this.prisma.prestation.findFirst({
      where: {
        particulierId: particulier.id,
        prestataireId: prestataire.id,
        prestataireServiceId: service.id,
        typeDeTache: typeDeTacheValue,
        statut: { in: openStatuts },
        createdAt: { gte: startOfDay, lte: endOfDay },
      },
      include: {
        particulier: { select: { prenom: true, nom: true, telephone: true } },
        prestataire: {
          select: { nom: true, avatarUrl: true, telephone: true },
        },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (existing) {
      throw new ConflictException(
        this.messagePrestationDoublonOuverte(existing.statut),
      );
    }

    const prestation = await this.prisma.prestation.create({
      data: {
        particulierId: particulier.id,
        prestataireId: prestataire.id,
        prestataireServiceId: service.id,
        typeDeTache: typeDeTacheValue,
        description: dto.description ?? null,
        imageUrl: dto.imageUrl ?? null,
        budget: dto.budget != null ? dto.budget : null,
        adresse: dto.adresse ?? null,
        latitude:
          dto.latitude != null && Number.isFinite(dto.latitude)
            ? dto.latitude
            : null,
        longitude:
          dto.longitude != null && Number.isFinite(dto.longitude)
            ? dto.longitude
            : null,
        codePostal: dto.codePostal ?? null,
        ville: dto.ville ?? null,
        noteParticulier: dto.noteParticulier ?? null,
        statut: StatutPrestation.EN_ATTENTE,
        lignes:
          offres.length > 0
            ? {
                create: offres.map((offre) => ({
                  offrePrestationId: offre.id,
                  libelle: offre.libelle,
                  prix: offre.prix,
                })),
              }
            : undefined,
      },
      include: {
        particulier: { select: { prenom: true, nom: true, telephone: true } },
        prestataire: { select: { nom: true, telephone: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    const nomClient =
      [particulier.prenom, particulier.nom].filter(Boolean).join(" ").trim() ||
      "Un client";
    await Promise.all([
      this.notifications.sendToUser(prestataire.user.id, {
        title: "Nouvelle demande de prestation",
        body: `${nomClient} vous a demandé une prestation (${service.service.libelle}${labels.length ? ` : ${labels.join(", ")}` : ""}).`,
        type: "prestation_created",
        data: { prestationId: prestation.id },
      }),
      this.sms.send(
        prestataire.telephone,
        `Mille Services: nouvelle demande de ${nomClient} pour ${service.service.libelle}. Ouvrez l'application pour repondre.`,
      ),
      this.retention
        .onSignificantActivity(particulierUserId, {
          reason: "demande_created",
        })
        .catch((e) =>
          this.logger.warn(
            `rétention demande_created: ${
              e instanceof Error ? e.message : String(e)
            }`,
          ),
        ),
    ]);

    return this.formatPrestation(prestation);
  }

  /**
   * Accepter une prestation (prestataire). Passe le statut en ACCEPTEE.
   * Le particulier est notifié.
   */
  async accepter(prestataireUserId: string, prestationId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, prestataireId: prestataire.id },
      include: {
        particulier: { select: { userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.EN_ATTENTE) {
      throw new BadRequestException(
        "Cette prestation n'est plus en attente d'acceptation",
      );
    }

    const updated = await this.prisma.prestation.update({
      where: { id: prestationId },
      data: {
        statut: StatutPrestation.ACCEPTEE,
        acceptedAt: new Date(),
      },
      include: {
        particulier: {
          select: { prenom: true, nom: true, telephone: true, userId: true },
        },
        prestataire: { select: { nom: true, telephone: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    await this.notifications.sendToUser(updated.particulier.userId, {
      title: "Prestation acceptée",
      body: `${updated.prestataire.nom} a accepté votre demande (${updated.prestataireService.service.libelle}).`,
      type: "prestation_accepted",
      data: { prestationId: updated.id },
    });

    return this.formatPrestation(updated);
  }

  /**
   * Démarrer une prestation (prestataire arrivé chez le client).
   * Passe le statut en EN_COURS.
   */
  async demarrer(prestataireUserId: string, prestationId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, prestataireId: prestataire.id },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.ACCEPTEE) {
      throw new BadRequestException(
        "Seule une prestation acceptée peut être démarrée",
      );
    }

    const now = new Date();
    const updated = await this.prisma.prestation.update({
      where: { id: prestationId },
      data: {
        statut: StatutPrestation.EN_COURS,
        startedAt: now,
      },
      include: {
        particulier: {
          select: { userId: true, prenom: true, nom: true, telephone: true },
        },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    const serviceLibelle =
      updated.prestataireService?.service?.libelle ?? "prestation";
    const prestataireNom = updated.prestataire.nom?.trim() || "Le prestataire";
    await Promise.all([
      this.notifications.sendToUser(updated.particulier.userId, {
        title: "Le prestataire est arrivé",
        body: `${prestataireNom} est arrivé à votre adresse pour « ${serviceLibelle} ».`,
        type: "prestation_prestataire_arrived",
        data: { prestationId: updated.id },
      }),
      this.sms.send(
        updated.particulier.telephone,
        `Mille Services: ${prestataireNom} est arrive pour ${serviceLibelle}.`,
      ),
    ]);

    return this.formatPrestation(updated);
  }

  /**
   * Refuser une prestation (prestataire). Passe le statut en REFUSEE.
   * Le particulier est notifié.
   */
  async refuser(prestataireUserId: string, prestationId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, prestataireId: prestataire.id },
      include: {
        particulier: { select: { userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.EN_ATTENTE) {
      throw new BadRequestException(
        "Cette prestation n'est plus en attente d'acceptation",
      );
    }

    const updated = await this.prisma.prestation.update({
      where: { id: prestationId },
      data: { statut: StatutPrestation.REFUSEE },
      include: {
        particulier: { select: { prenom: true, nom: true, userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    await this.notifications.sendToUser(updated.particulier.userId, {
      title: "Prestation refusée",
      body: `${updated.prestataire.nom} a refusé votre demande (${updated.prestataireService.service.libelle}).`,
      type: "prestation_refused",
      data: { prestationId: updated.id },
    });

    return this.formatPrestation(updated);
  }

  /**
   * Annulation par le client ou le prestataire, tant que la prestation
   * n'a pas démarré (EN_ATTENTE ou ACCEPTEE). Interdit dès EN_COURS.
   */
  async annuler(userId: string, role: string, prestationId: string) {
    if (role === "PARTICULIER") {
      return this.annulerParParticulier(userId, prestationId);
    }
    if (role === "PRESTATAIRE") {
      return this.annulerParPrestataire(userId, prestationId);
    }
    throw new ForbiddenException("Accès non autorisé");
  }

  private readonly statutsAnnulables: StatutPrestation[] = [
    StatutPrestation.EN_ATTENTE,
    StatutPrestation.ACCEPTEE,
  ];

  private messageAnnulationImpossible() {
    return "Cette demande ne peut plus être annulée : la prestation a déjà démarré.";
  }

  private async annulerParParticulier(
    particulierUserId: string,
    prestationId: string,
  ) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true, prenom: true, nom: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataire: { include: { user: { select: { id: true } } } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (!this.statutsAnnulables.includes(prestation.statut)) {
      throw new BadRequestException(this.messageAnnulationImpossible());
    }

    const cancelled = await this.prisma.prestation.updateMany({
      where: {
        id: prestationId,
        particulierId: particulier.id,
        statut: { in: this.statutsAnnulables },
      },
      data: {
        statut: StatutPrestation.ANNULEE,
        annulePar: Role.PARTICULIER,
      },
    });
    if (cancelled.count === 0) {
      throw new BadRequestException(this.messageAnnulationImpossible());
    }

    const updated = await this.prisma.prestation.findUniqueOrThrow({
      where: { id: prestationId },
      include: {
        particulier: { select: { prenom: true, nom: true, userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    const nomClient = `${particulier.prenom} ${particulier.nom}`.trim();
    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "prestation";
    await Promise.all([
      this.notifications.sendToUser(prestation.prestataire.user.id, {
        title: "Demande annulée",
        body: `${nomClient || "Le client"} a annulé la demande (${serviceLibelle}).`,
        type: "prestation_cancelled",
        data: { prestationId: updated.id },
      }),
      this.sms.send(
        prestation.prestataire.telephone,
        `Mille Services: ${nomClient || "Le client"} a annule la demande ${serviceLibelle}.`,
      ),
    ]);

    return this.formatPrestation(updated);
  }

  private async annulerParPrestataire(
    prestataireUserId: string,
    prestationId: string,
  ) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true, nom: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, prestataireId: prestataire.id },
      include: {
        particulier: { select: { userId: true, telephone: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (!this.statutsAnnulables.includes(prestation.statut)) {
      throw new BadRequestException(this.messageAnnulationImpossible());
    }

    const cancelled = await this.prisma.prestation.updateMany({
      where: {
        id: prestationId,
        prestataireId: prestataire.id,
        statut: { in: this.statutsAnnulables },
      },
      data: {
        statut: StatutPrestation.ANNULEE,
        annulePar: Role.PRESTATAIRE,
      },
    });
    if (cancelled.count === 0) {
      throw new BadRequestException(this.messageAnnulationImpossible());
    }

    const updated = await this.prisma.prestation.findUniqueOrThrow({
      where: { id: prestationId },
      include: {
        particulier: { select: { prenom: true, nom: true, userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "prestation";
    await Promise.all([
      this.notifications.sendToUser(prestation.particulier.userId, {
        title: "Demande annulée",
        body: `${prestataire.nom || "Le prestataire"} a annulé la demande (${serviceLibelle}).`,
        type: "prestation_cancelled",
        data: { prestationId: updated.id },
      }),
      this.sms.send(
        prestation.particulier.telephone,
        `Mille Services: ${prestataire.nom || "Le prestataire"} a annule votre demande ${serviceLibelle}.`,
      ),
    ]);

    return this.formatPrestation(updated);
  }

  /**
   * Note (1 à 5) et commentaire du client sur une prestation payée.
   * Un seul avis par prestation ; un nouvel envoi met à jour l'avis existant.
   */
  async noter(
    particulierUserId: string,
    prestationId: string,
    dto: { note: number; commentaire?: string; anonyme?: boolean },
  ) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true, prenom: true, nom: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataire: { include: { user: { select: { id: true } } } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.PAYEE) {
      throw new BadRequestException(
        "Vous pourrez noter le prestataire une fois la prestation payée",
      );
    }

    const commentaire = dto.commentaire?.trim() || null;
    const anonyme = dto.anonyme === true;
    const avis = await this.prisma.avisPrestataire.upsert({
      where: { prestationId },
      create: {
        particulierId: particulier.id,
        prestataireId: prestation.prestataireId,
        prestationId,
        note: dto.note,
        commentaire,
        anonyme,
      },
      update: {
        note: dto.note,
        commentaire,
        anonyme,
      },
    });

    const nomClient = anonyme
      ? "Un client"
      : `${particulier.prenom} ${particulier.nom}`.trim();
    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "prestation";
    await this.notifications.sendToUser(prestation.prestataire.user.id, {
      title: "Nouvel avis",
      body: `${nomClient || "Un client"} a noté « ${serviceLibelle} » : ${dto.note}/5.`,
      type: "prestation_reviewed",
      data: { prestationId },
    });

    return {
      note: avis.note,
      commentaire: avis.commentaire,
      anonyme: avis.anonyme,
    };
  }

  /**
   * Terminer une prestation (prestataire). Passe le statut en TERMINEE.
   * Le particulier est notifié (pour procéder au paiement).
   */
  async terminer(prestataireUserId: string, prestationId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, prestataireId: prestataire.id },
      include: {
        particulier: { select: { userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.EN_COURS) {
      throw new BadRequestException(
        "Indiquez d'abord votre arrivée sur place avant de terminer la prestation",
      );
    }

    const updated = await this.prisma.prestation.update({
      where: { id: prestationId },
      data: {
        statut: StatutPrestation.TERMINEE,
        completedAt: new Date(),
      },
      include: {
        particulier: { select: { prenom: true, nom: true, userId: true } },
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });

    await this.notifications.sendToUser(updated.particulier.userId, {
      title: "Prestation terminée",
      body: `${updated.prestataire.nom} a terminé la prestation. Vous pouvez procéder au paiement.`,
      type: "prestation_completed",
      data: { prestationId: updated.id },
    });

    return this.formatPrestation(updated);
  }

  /**
   * Marquer une prestation comme payée (particulier). Statut -> PAYEE.
   * Le prestataire est notifié. (À appeler après intégration paiement.)
   */
  async marquerPayee(
    particulierUserId: string,
    prestationId: string,
    dto?: PayerPrestationDto,
  ) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataire: { include: { user: { select: { id: true } } } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.TERMINEE) {
      throw new BadRequestException(
        "Seule une prestation terminée peut être payée",
      );
    }

    const rawAmount = this.resolveGrossPaymentAmountFcfa(prestation);
    if (rawAmount == null || Number.isNaN(rawAmount) || rawAmount <= 0) {
      throw new BadRequestException("Montant de la prestation introuvable");
    }
    await this.points.reserveForPayment(
      particulierUserId,
      prestationId,
      dto?.points ?? 0,
      rawAmount,
    );

    const updated = await this.settlePrestationAsPaidInternal(
      particulierUserId,
      prestationId,
      rawAmount,
      "app_manual",
    );

    return this.formatPrestation(updated);
  }

  /**
   * Initie un encaissement SamirPay (`initPayment`) pour une prestation terminée.
   * La confirmation se fait en interrogeant le statut SamirPay (pas d’IPN documentée).
   */
  async initPaydunyaCheckout(
    particulierUserId: string,
    prestationId: string,
    requestedPoints = 0,
  ) {
    if (!this.samirpay.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement SamirPay non configuré sur le serveur",
      );
    }

    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true, prenom: true, nom: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.TERMINEE) {
      throw new BadRequestException(
        "Seule une prestation terminée peut être payée en ligne",
      );
    }

    const amount = this.resolveGrossPaymentAmountFcfa(prestation);
    if (amount == null || amount <= 0) {
      throw new BadRequestException(
        "Montant de paiement indisponible : chaque prestation doit avoir un prix",
      );
    }

    const reservation = await this.points.reserveForPayment(
      particulierUserId,
      prestationId,
      requestedPoints,
      amount,
    );
    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "Prestation";
    if (reservation.amountDue <= 0) {
      await this.settlePrestationAsPaidInternal(
        particulierUserId,
        prestationId,
        amount,
        "points",
      );
      return {
        paidWithPoints: true,
        amountFcfa: 0,
        catalogAmountFcfa: amount,
        pointsUtilises: reservation.points,
        description: serviceLibelle,
      };
    }

    try {
      const orderId = `pst_${prestation.id}_${String(Date.now())}`;
      this.logger.log(
        `Paiement prestation init SamirPay prestationId=${prestationId} particulierId=${particulier.id} amountFcfa=${String(reservation.amountDue)} points=${String(reservation.points)} service="${serviceLibelle.slice(0, 80)}"`,
      );

      const inv = await this.samirpay.initPayment({
        amountFcfa: reservation.amountDue,
        orderId,
      });
      await this.samirpay.saveIntent({
        orderId,
        transactionId: inv.transactionId,
        kind: "prestation",
        amountFcfa: reservation.amountDue,
        checkoutUrl: inv.checkoutUrl,
        meta: {
          kind: "prestation",
          prestationId: prestation.id,
          particulierId: particulier.id,
          catalogGrossFcfa: amount,
          pointsUtilises: reservation.points,
        },
      });

      return {
        paidWithPoints: false,
        amountFcfa: reservation.amountDue,
        catalogAmountFcfa: amount,
        pointsUtilises: reservation.points,
        invoiceToken: inv.publicToken,
        checkoutUrl: inv.checkoutUrl ?? "",
        description: serviceLibelle,
      };
    } catch (error) {
      await this.points.releaseForPayment(particulierUserId, prestationId);
      throw error;
    }
  }

  /**
   * Le cashin SamirPay ne prend pas d’opérateur : on renvoie le lien créé à l’init.
   * L’écran mobile ouvre cette URL (Wave, Orange Money ou Free se choisissent chez SamirPay).
   */
  async softPayPrestation(
    particulierUserId: string,
    prestationId: string,
    dto: SoftPayPrestationDto,
  ) {
    if (!this.samirpay.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement SamirPay non configuré sur le serveur",
      );
    }

    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.TERMINEE) {
      throw new BadRequestException(
        "Seule une prestation terminée peut être payée en ligne",
      );
    }

    const amount = this.resolveGrossPaymentAmountFcfa(prestation);
    if (amount == null || amount <= 0) {
      throw new BadRequestException(
        "Montant de paiement indisponible : chaque prestation doit avoir un prix",
      );
    }

    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "Prestation";
    const invoiceToken = dto.invoiceToken.trim();
    const intent = await this.samirpay.findIntent(invoiceToken);
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (!intent || intent.kind !== "prestation" || meta?.prestationId !== prestation.id) {
      throw new BadRequestException(
        "Paiement SamirPay introuvable. Relancez le paiement.",
      );
    }

    const url = intent.checkoutUrl?.trim() || undefined;
    const telMask =
      dto.telephone.replace(/\s+/g, "").length >= 2
        ? `***${dto.telephone.replace(/\s+/g, "").slice(-2)}`
        : "[short]";
    this.logger.log(
      `Paiement prestation SamirPay lien prestationId=${prestationId} method=${dto.method} url=${url ? "yes" : "no"} tel=${telMask}`,
    );

    return {
      amountFcfa: amount,
      invoiceToken,
      description: serviceLibelle,
      softPay: {
        url,
        message: url
          ? "Ouvrez la page SamirPay pour valider le paiement."
          : "Paiement initié. Validez-le dans votre application mobile money.",
      },
    };
  }

  /**
   * Interroge SamirPay et enregistre le paiement si le statut est payé.
   */
  async syncPaydunyaPrestationPayment(
    particulierUserId: string,
    prestationId: string,
    invoiceToken: string,
  ): Promise<{ paid: boolean; error?: string }> {
    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulier: { userId: particulierUserId } },
      select: { id: true, statut: true },
    });
    if (!prestation) {
      return { paid: false, error: "prestation_not_found" };
    }
    if (prestation.statut === StatutPrestation.PAYEE) {
      return { paid: true };
    }

    const intent = await this.samirpay.findIntent(invoiceToken);
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (!intent || intent.kind !== "prestation" || meta?.prestationId !== prestation.id) {
      return { paid: false, error: "payment_not_found" };
    }

    const status = await this.samirpay.getPaymentStatus(
      intent.transactionId || intent.orderId,
    );
    if (status.state !== "paid") {
      return { paid: false, error: `status_${status.state}` };
    }
    const paidAmount = status.amountFcfa ?? intent.amountFcfa;
    if (Math.abs(paidAmount - intent.amountFcfa) > 1) {
      this.logger.warn(
        `SamirPay prestation écart montant payé=${String(paidAmount)} attendu=${String(intent.amountFcfa)} prestation=${prestation.id}`,
      );
      return { paid: false, error: "amount_mismatch" };
    }

    const catalogGross = Number(meta?.catalogGrossFcfa ?? intent.amountFcfa);
    await this.settlePrestationAsPaidInternal(
      particulierUserId,
      prestation.id,
      Number.isFinite(catalogGross) && catalogGross > 0
        ? catalogGross
        : intent.amountFcfa,
      "samirpay",
    );
    return { paid: true };
  }

  async releasePointReservation(particulierUserId: string, prestationId: string) {
    await this.points.releaseForPayment(particulierUserId, prestationId);
    return { released: true };
  }

  /**
   * Initie un paiement carte Stripe (PaymentIntent) pour une prestation terminée.
   */
  async initStripeCheckout(
    particulierUserId: string,
    prestationId: string,
    requestedPoints = 0,
    currency?: string,
  ) {
    if (!this.stripe.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement Stripe non configuré sur le serveur",
      );
    }

    const particulier = await this.prisma.particulier.findUnique({
      where: { userId: particulierUserId },
      select: { id: true, prenom: true, nom: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulierId: particulier.id },
      include: {
        prestataire: { select: { nom: true } },
        prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }
    if (prestation.statut !== StatutPrestation.TERMINEE) {
      throw new BadRequestException(
        "Seule une prestation terminée peut être payée en ligne",
      );
    }

    const amount = this.resolveGrossPaymentAmountFcfa(prestation);
    if (amount == null || amount <= 0) {
      throw new BadRequestException(
        "Montant de paiement indisponible : chaque prestation doit avoir un prix",
      );
    }

    const reservation = await this.points.reserveForPayment(
      particulierUserId,
      prestationId,
      requestedPoints,
      amount,
    );
    const serviceLibelle =
      prestation.prestataireService?.service?.libelle ?? "Prestation";
    if (reservation.amountDue <= 0) {
      await this.settlePrestationAsPaidInternal(
        particulierUserId,
        prestationId,
        amount,
        "points",
      );
      return {
        paidWithPoints: true,
        amountFcfa: 0,
        catalogAmountFcfa: amount,
        pointsUtilises: reservation.points,
        description: serviceLibelle,
      };
    }

    try {
      const orderId = `pst_stripe_${prestation.id}_${String(Date.now())}`;
      const inv = await this.stripe.createPrestationPaymentIntent({
        amountFcfa: reservation.amountDue,
        orderId,
        description: `Mille Services — ${serviceLibelle}`,
        currency,
        metadata: {
          kind: "stripe_prestation",
          prestationId: prestation.id,
          particulierId: particulier.id,
          particulierUserId,
          catalogGrossFcfa: String(amount),
          pointsUtilises: String(reservation.points),
        },
      });

      return {
        paidWithPoints: false,
        amountFcfa: reservation.amountDue,
        catalogAmountFcfa: amount,
        pointsUtilises: reservation.points,
        description: serviceLibelle,
        paymentIntentId: inv.paymentIntentId,
        clientSecret: inv.clientSecret,
        publishableKey: inv.publishableKey,
        currency: inv.currency,
        invoiceToken: inv.paymentIntentId,
      };
    } catch (error) {
      await this.points.releaseForPayment(particulierUserId, prestationId);
      throw error;
    }
  }

  /**
   * Confirme un PaymentIntent Stripe (polling app) et solde la prestation.
   */
  async syncStripePrestationPayment(
    particulierUserId: string,
    prestationId: string,
    paymentIntentId: string,
  ): Promise<{ paid: boolean; error?: string }> {
    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulier: { userId: particulierUserId } },
      select: { id: true, statut: true },
    });
    if (!prestation) {
      return { paid: false, error: "prestation_not_found" };
    }
    if (prestation.statut === StatutPrestation.PAYEE) {
      return { paid: true };
    }

    const intent = await this.stripe.findIntent(paymentIntentId);
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (
      !intent ||
      intent.kind !== "stripe_prestation" ||
      meta?.prestationId !== prestation.id
    ) {
      return { paid: false, error: "payment_not_found" };
    }

    const pi = await this.stripe.retrievePaymentIntent(
      intent.transactionId || paymentIntentId,
    );
    if (pi.status !== "succeeded") {
      return { paid: false, error: `status_${pi.status}` };
    }

    const intentCurrency = String(meta?.currency ?? this.stripe.getDefaultCurrency())
      .trim()
      .toLowerCase();
    const paidStripe = pi.amount_received || pi.amount;
    const expectedStripe =
      Number(meta?.amountStripe) > 0
        ? Number(meta.amountStripe)
        : this.stripe.toStripeAmount(
            await this.stripe.convertFromXof(
              intent.amountFcfa,
              intentCurrency,
            ),
            intentCurrency,
          );
    if (Math.abs(paidStripe - expectedStripe) > 1) {
      this.logger.warn(
        `Stripe prestation écart montant payé=${String(paidStripe)} attendu=${String(expectedStripe)} (${intentCurrency}) prestation=${prestation.id}`,
      );
      return { paid: false, error: "amount_mismatch" };
    }

    const catalogGross = Number(meta?.catalogGrossFcfa ?? intent.amountFcfa);
    await this.settlePrestationAsPaidInternal(
      particulierUserId,
      prestation.id,
      Number.isFinite(catalogGross) && catalogGross > 0
        ? catalogGross
        : intent.amountFcfa,
      "stripe",
    );
    return { paid: true };
  }

  /** Webhook Stripe : solde la prestation sans JWT client. */
  async settleStripePaymentIntentFromWebhook(
    paymentIntentId: string,
  ): Promise<{ settled: boolean; reason?: string }> {
    const intent = await this.stripe.findIntent(paymentIntentId);
    const meta =
      intent?.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : null;
    if (!intent || intent.kind !== "stripe_prestation") {
      return { settled: false, reason: "intent_not_found" };
    }

    const prestationId = String(meta?.prestationId ?? "");
    const particulierUserId = String(meta?.particulierUserId ?? "");
    if (!prestationId || !particulierUserId) {
      return { settled: false, reason: "meta_incomplete" };
    }

    const prestation = await this.prisma.prestation.findUnique({
      where: { id: prestationId },
      select: { id: true, statut: true },
    });
    if (!prestation) {
      return { settled: false, reason: "prestation_not_found" };
    }
    if (prestation.statut === StatutPrestation.PAYEE) {
      return { settled: true, reason: "already_paid" };
    }

    const pi = await this.stripe.retrievePaymentIntent(
      intent.transactionId || paymentIntentId,
    );
    if (pi.status !== "succeeded") {
      return { settled: false, reason: `status_${pi.status}` };
    }

    const catalogGross = Number(meta?.catalogGrossFcfa ?? intent.amountFcfa);
    await this.settlePrestationAsPaidInternal(
      particulierUserId,
      prestation.id,
      Number.isFinite(catalogGross) && catalogGross > 0
        ? catalogGross
        : intent.amountFcfa,
      "stripe",
    );
    return { settled: true };
  }

  /** Somme des prestations choisies. */
  private computeCatalogPaymentAmountFcfa(p: {
    lignes?: Array<{ prix?: unknown }> | null;
  }): number | null {
    const base = sumPrestationPricesFcfa((p.lignes ?? []).map((ligne) => ligne.prix));
    if (base == null) return null;
    return computePrestationTotalToChargeFcfa(base);
  }

  /** Montant brut à encaisser, calculé depuis les prix des prestations de la demande. */
  private resolveGrossPaymentAmountFcfa(prestation: {
    lignes?: Array<{ prix?: unknown }> | null;
  }): number | null {
    const computed = this.computeCatalogPaymentAmountFcfa(prestation);
    if (computed != null && computed > 0) return computed;
    return null;
  }

  /**
   * Réduction points = offre plateforme au client.
   * Le prestataire conserve toujours son net (~65 %).
   * Seule la commission plateforme est réduite (éventuellement à 0) ;
   * l'excédent de réduction est absorbé par la plateforme, jamais sur le pro.
   */
  private applyPointsDiscount(
    split: { gross: number; fee: number; net: number; rate: number },
    discountFcfa: number,
  ) {
    const discount = Math.min(Math.max(0, discountFcfa), split.gross);
    const fee = Math.max(0, Math.round((split.fee - discount) * 100) / 100);
    const net = Math.round(split.net * 100) / 100;
    const platformAbsorbFcfa = Math.max(
      0,
      Math.round((discount - split.fee) * 100) / 100,
    );
    return { fee, net, platformAbsorbFcfa };
  }

  private async settlePrestationAsPaidInternal(
    particulierUserId: string,
    prestationId: string,
    grossAmount: number,
    paymentSource: string,
  ) {
    const rowForSplit = await this.prisma.prestation.findUnique({
      where: { id: prestationId },
      include: { prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } } },
    });
    const splitOpts = rowForSplit
      ? this.prestationSplitCommissionOpts(rowForSplit)
      : undefined;
    // Assure le cache du taux global (admin) avant le split wallet.
    await this.wallets.refreshCommissionRate();
    const split = this.wallets.splitPrestationAmount(grossAmount, {
      ...splitOpts,
      serviceCommissionRate:
        rowForSplit?.prestataireService?.service?.commissionRate ?? null,
    });

    const { updated, didSettle } = await this.prisma.$transaction(
      async (tx) => {
        const current = await tx.prestation.findUnique({
          where: { id: prestationId },
          select: { statut: true },
        });
        if (current?.statut === StatutPrestation.PAYEE) {
          const row = await tx.prestation.findUniqueOrThrow({
            where: { id: prestationId },
            include: {
              particulier: { select: { prenom: true, nom: true } },
              prestataire: {
                select: {
                  nom: true,
                  user: { select: { id: true } },
                },
              },
              prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
            },
          });
          return { updated: row, didSettle: false };
        }
        if (current?.statut !== StatutPrestation.TERMINEE) {
          throw new BadRequestException(
            "Seule une prestation terminée peut être payée",
          );
        }

        const reservation = await tx.pointMovement.findUnique({
          where: { reference: `reserve:${prestationId}` },
        });
        const pointsUsed =
          reservation && reservation.points < 0 ? -reservation.points : 0;
        const discount = Math.min(grossAmount, pointsUsed * POINT_VALUE_FCFA);
        const adjusted = this.applyPointsDiscount(split, discount);

        const p = await tx.prestation.update({
          where: { id: prestationId },
          data: {
            statut: StatutPrestation.PAYEE,
            pointsUtilises: pointsUsed,
            reductionPointsFcfa: discount,
          },
          include: {
            particulier: { select: { prenom: true, nom: true } },
            prestataire: {
              select: {
                nom: true,
                user: { select: { id: true } },
              },
            },
            prestataireService: { include: { service: true } },
        lignes: { orderBy: { createdAt: "asc" } },
          },
        });

        const generalWallet = await this.wallets.ensureGeneralWallet(tx);
        const prestWallet = await this.wallets.ensurePrestataireWallet(
          p.prestataireId,
          tx,
        );

        const settleMeta = {
          gross: split.gross,
          fee: adjusted.fee,
          net: adjusted.net,
          pointsDiscountFcfa: discount,
          platformAbsorbFcfa: adjusted.platformAbsorbFcfa,
          rate: split.rate,
          provider: paymentSource,
        };

        // Brut entier → wallet général (caisse maître).
        if (split.gross > 0) {
          await this.wallets.creditWallet({
            tx,
            walletId: generalWallet.id,
            amount: split.gross,
            type: TransactionType.PRESTATION,
            prestationId: p.id,
            createdByUserId: particulierUserId,
            meta: settleMeta,
          });
        }

        // Part prestataire allouée (reste dans le général jusqu’au retrait).
        if (adjusted.net > 0) {
          await this.wallets.creditWallet({
            tx,
            walletId: prestWallet.id,
            amount: adjusted.net,
            type: TransactionType.PRESTATION,
            prestationId: p.id,
            createdByUserId: particulierUserId,
            meta: settleMeta,
          });
        }

        await this.points.awardPrestation(tx, {
          prestationId: p.id,
          clientUserId: particulierUserId,
          providerUserId: p.prestataire.user.id,
        });

        return { updated: p, didSettle: true };
      },
    );

    if (didSettle) {
      await this.notifications.sendToUser(updated.prestataire.user.id, {
        title: "Prestation payée",
        body: `Le client a réglé la prestation ${updated.prestataireService.service.libelle}.`,
        type: "prestation_paid",
        data: { prestationId: updated.id },
      });
    }

    return updated;
  }

  /** Base « travail » pour le split : somme des prestations. */
  private prestationSplitCommissionOpts(p: {
    lignes?: Array<{ prix?: unknown }> | null;
  }): { baseWorkFcfa: number } | undefined {
    const baseWorkFcfa = sumPrestationPricesFcfa(
      (p.lignes ?? []).map((ligne) => ligne.prix),
    );
    if (baseWorkFcfa == null) return undefined;
    return { baseWorkFcfa };
  }

  /**
   * Liste des prestations pour l'utilisateur connecté (particulier ou prestataire).
   */
  async listForUser(userId: string, role: "PARTICULIER" | "PRESTATAIRE") {
    if (role === "PARTICULIER") {
      const particulier = await this.prisma.particulier.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (!particulier) return [];
      const list = await this.prisma.prestation.findMany({
        where: { particulierId: particulier.id },
        orderBy: { createdAt: "desc" },
        include: {
          prestataire: {
            select: {
              id: true,
              nom: true,
              avatarUrl: true,
              telephone: true,
              avis: { select: { note: true } },
            },
          },
          prestataireService: { include: { service: true } },
        lignes: {
          orderBy: { createdAt: "asc" as const },
          include: {
            offrePrestation: { select: { cataloguePrestationId: true } },
          },
        },
          avis: { select: { note: true, commentaire: true, anonyme: true } },
        },
      });
      return list.map((p) => this.formatPrestation(p));
    }

    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) return [];
    await this.abonnements.assertPrestataireHasActiveAbonnement(userId);
    const list = await this.prisma.prestation.findMany({
      where: { prestataireId: prestataire.id },
      orderBy: { createdAt: "desc" },
        include: {
          particulier: {
            select: {
              prenom: true,
              nom: true,
              telephone: true,
              latitude: true,
              longitude: true,
            },
          },
          prestataireService: { include: { service: true } },
          lignes: {
            orderBy: { createdAt: "asc" as const },
            include: {
              offrePrestation: { select: { cataloguePrestationId: true } },
            },
          },
          avis: { select: { note: true, commentaire: true, anonyme: true } },
        },
    });
    return list.map((p) => this.formatPrestationWithCoords(p));
  }

  /**
   * Récupère une prestation par ID avec prestataire et particulier (dont lat/lng).
   * Réservé au particulier ou au prestataire concerné par cette prestation.
   */
  async findById(prestationId: string, userId: string, role: string) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId },
      select: { id: true },
    });
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });

    const prestation = await this.prisma.prestation.findUnique({
      where: { id: prestationId },
      include: {
        particulier: {
          select: {
            prenom: true,
            nom: true,
            telephone: true,
            latitude: true,
            longitude: true,
          },
        },
        prestataire: {
          select: {
            nom: true,
            telephone: true,
            avatarUrl: true,
            adresse: true,
            latitude: true,
            longitude: true,
          },
        },
        prestataireService: { include: { service: true } },
        lignes: {
          orderBy: { createdAt: "asc" },
          include: {
            offrePrestation: { select: { cataloguePrestationId: true } },
          },
        },
        avis: { select: { note: true, commentaire: true, anonyme: true } },
      },
    });

    if (!prestation) {
      throw new BadRequestException("Prestation introuvable");
    }

    const isParticulier =
      role === "PARTICULIER" && particulier?.id === prestation.particulierId;
    const isPrestataire =
      role === "PRESTATAIRE" && prestataire?.id === prestation.prestataireId;
    if (!isParticulier && !isPrestataire) {
      throw new ForbiddenException("Accès non autorisé à cette prestation");
    }
    if (isPrestataire) {
      await this.abonnements.assertPrestataireHasActiveAbonnement(userId);
    }

    return this.formatPrestationWithCoords(prestation);
  }

  private formatPrestationWithCoords(p: any) {
    const interventionLat =
      p.latitude != null && Number.isFinite(Number(p.latitude))
        ? Number(p.latitude)
        : null;
    const interventionLng =
      p.longitude != null && Number.isFinite(Number(p.longitude))
        ? Number(p.longitude)
        : null;
    return {
      id: p.id,
      statut: p.statut,
      typeDeTache: p.typeDeTache ?? undefined,
      description: p.description ?? undefined,
      imageUrl: p.imageUrl ?? undefined,
      budget: p.budget != null ? Number(p.budget) : undefined,
      adresse: p.adresse,
      latitude: interventionLat,
      longitude: interventionLng,
      codePostal: p.codePostal,
      ville: p.ville,
      noteParticulier: p.noteParticulier,
      acceptedAt: p.acceptedAt,
      startedAt: p.startedAt,
      completedAt: p.completedAt,
      createdAt: p.createdAt,
      annulePar: p.annulePar ?? undefined,
      particulier: p.particulier
        ? {
            prenom: p.particulier.prenom,
            nom: p.particulier.nom,
            telephone: p.particulier.telephone ?? undefined,
            // Priorité au lieu d'intervention de la demande.
            latitude: interventionLat ?? (p.particulier.latitude != null
              ? Number(p.particulier.latitude)
              : null),
            longitude: interventionLng ?? (p.particulier.longitude != null
              ? Number(p.particulier.longitude)
              : null),
          }
        : undefined,
      prestataire: p.prestataire
        ? {
            nom: p.prestataire.nom,
            telephone: p.prestataire.telephone ?? undefined,
            avatarUrl: p.prestataire.avatarUrl,
            adresse: p.prestataire.adresse,
            latitude:
              p.prestataire.latitude != null
                ? Number(p.prestataire.latitude)
                : null,
            longitude:
              p.prestataire.longitude != null
                ? Number(p.prestataire.longitude)
                : null,
          }
        : undefined,
      // Le tarif est sur PrestataireService ; ne pas exiger la relation Service (catalogue)
      // sinon `service` disparaît du JSON alors que `tarif_horaire` est bien en base.
      service: this.formatPrestationServicePayload(p),
      prestations: this.formatDemandeLignes(p.lignes),
      avis: this.formatAvis(p.avis),
    };
  }

  private formatPrestation(p: any) {
    return {
      id: p.id,
      statut: p.statut,
      typeDeTache: p.typeDeTache ?? undefined,
      description: p.description ?? undefined,
      imageUrl: p.imageUrl ?? undefined,
      budget: p.budget != null ? Number(p.budget) : undefined,
      adresse: p.adresse,
      latitude:
        p.latitude != null && Number.isFinite(Number(p.latitude))
          ? Number(p.latitude)
          : null,
      longitude:
        p.longitude != null && Number.isFinite(Number(p.longitude))
          ? Number(p.longitude)
          : null,
      codePostal: p.codePostal,
      ville: p.ville,
      noteParticulier: p.noteParticulier,
      acceptedAt: p.acceptedAt,
      startedAt: p.startedAt,
      completedAt: p.completedAt,
      createdAt: p.createdAt,
      annulePar: p.annulePar ?? undefined,
      particulier: p.particulier
        ? {
            prenom: p.particulier.prenom,
            nom: p.particulier.nom,
            telephone: p.particulier.telephone ?? undefined,
          }
        : undefined,
      prestataire: p.prestataire
        ? {
            id: p.prestataire.id,
            nom: p.prestataire.nom,
            telephone: p.prestataire.telephone ?? undefined,
            avatarUrl: p.prestataire.avatarUrl,
            ...this.formatPrestataireNotes(p.prestataire.avis),
          }
        : undefined,
      service: this.formatPrestationServicePayload(p),
      prestations: this.formatDemandeLignes(p.lignes),
      avis: this.formatAvis(p.avis),
    };
  }

  private formatDemandeLignes(lignes: unknown) {
    if (!Array.isArray(lignes)) return [];
    return lignes.map(
      (ligne: {
        id: string;
        offrePrestationId: string;
        libelle: string;
        prix: unknown;
        offrePrestation?: { cataloguePrestationId?: string | null } | null;
      }) => ({
        id: ligne.id,
        offrePrestationId: ligne.offrePrestationId,
        cataloguePrestationId:
          ligne.offrePrestation?.cataloguePrestationId ?? null,
        libelle: ligne.libelle,
        prix: ligne.prix != null ? Number(ligne.prix) : null,
      }),
    );
  }

  private formatPrestataireNotes(
    avis: { note?: number }[] | null | undefined,
  ) {
    if (!Array.isArray(avis) || avis.length === 0) return {};
    const notes = avis
      .map((item) => item.note)
      .filter((note): note is number => typeof note === "number");
    if (notes.length === 0) return {};
    const average = notes.reduce((sum, note) => sum + note, 0) / notes.length;
    return {
      noteMoyenne: Math.round(average * 10) / 10,
      noteSur: 5,
      nbAvis: notes.length,
    };
  }

  private formatAvis(
    avis:
      | {
          note?: number;
          commentaire?: string | null;
          anonyme?: boolean | null;
        }
      | null
      | undefined,
  ) {
    if (!avis || avis.note == null) return null;
    return {
      note: avis.note,
      commentaire: avis.commentaire ?? null,
      anonyme: avis.anonyme === true,
    };
  }

  /**
   * Expire les demandes EN_ATTENTE sans réponse depuis 3 h :
   * statut EXPIREE, prestataire indisponible, SMS + notif aux deux parties.
   * Retourne le nombre de demandes traitées.
   */
  async expireStaleDemandes(): Promise<number> {
    const cutoff = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const stale = await this.prisma.prestation.findMany({
      where: {
        statut: StatutPrestation.EN_ATTENTE,
        createdAt: { lte: cutoff },
      },
      select: {
        id: true,
        prestataireId: true,
        particulier: {
          select: {
            userId: true,
            telephone: true,
            prenom: true,
            nom: true,
          },
        },
        prestataire: {
          select: {
            userId: true,
            telephone: true,
            nom: true,
          },
        },
        prestataireService: {
          select: { service: { select: { libelle: true } } },
        },
      },
      take: 50,
    });
    if (stale.length === 0) return 0;

    let expired = 0;
    for (const row of stale) {
      const updated = await this.prisma.prestation.updateMany({
        where: {
          id: row.id,
          statut: StatutPrestation.EN_ATTENTE,
        },
        data: { statut: StatutPrestation.EXPIREE },
      });
      if (updated.count === 0) continue;

      await this.prisma.prestataire.update({
        where: { id: row.prestataireId },
        data: { disponible: false },
      });

      const serviceLibelle =
        row.prestataireService.service.libelle?.trim() || "prestation";
      const clientName =
        [row.particulier.prenom, row.particulier.nom]
          .filter(Boolean)
          .join(" ")
          .trim() || "le client";
      const prestataireName = row.prestataire.nom?.trim() || "le prestataire";

      await Promise.all([
        this.notifications.sendToUser(row.particulier.userId, {
          title: "Demande expirée",
          body: `Aucune réponse de ${prestataireName} sous 3 h. Votre demande (${serviceLibelle}) a expiré.`,
          type: "prestation_expired",
          data: { prestationId: row.id },
        }),
        this.notifications.sendToUser(row.prestataire.userId, {
          title: "Demande expirée",
          body: `Vous n'avez pas répondu à la demande de ${clientName} (${serviceLibelle}) sous 3 h. Vous êtes passé en indisponible.`,
          type: "prestation_expired",
          data: { prestationId: row.id },
        }),
        this.sms.send(
          row.particulier.telephone,
          `Mille Services: aucune reponse sous 3h. Votre demande (${serviceLibelle}) a expire.`,
        ),
        this.sms.send(
          row.prestataire.telephone,
          `Mille Services: demande de ${clientName} expiree (sans reponse sous 3h). Vous etes passe en indisponible.`,
        ),
      ]);
      expired += 1;
    }
    return expired;
  }

  /** Message affiché au particulier si une demande ouverte existe déjà (même jour, même prestataire / service). */
  private messagePrestationDoublonOuverte(statut: StatutPrestation): string {
    const base =
      "Vous avez déjà une demande en cours pour ce prestataire et ce service aujourd'hui. ";
    switch (statut) {
      case StatutPrestation.EN_ATTENTE:
        return (
          base +
          "Elle est en attente de réponse du prestataire. Retournez à l'écran d'accueil ou consultez vos notifications pour la suivre — vous ne pouvez pas en créer une seconde tant qu'elle n'est pas terminée ou annulée."
        );
      case StatutPrestation.ACCEPTEE:
        return (
          base +
          "Elle a été acceptée et attend le démarrage. Ouvrez la prestation en cours depuis vos notifications ou votre historique."
        );
      case StatutPrestation.EN_COURS:
        return (
          base +
          "Elle est actuellement en cours. Suivez-la depuis l'écran de déroulement déjà ouvert ou vos notifications."
        );
      case StatutPrestation.TERMINEE:
        return (
          base +
          "Elle est terminée et en attente de paiement. Réglez le paiement de cette prestation avant d'en demander une nouvelle identique aujourd'hui."
        );
      default:
        return (
          base +
          "Consultez la prestation existante avant d'en créer une nouvelle."
        );
    }
  }

  /** Tarif horaire affiché / facturé : `Service.tarifs` (admin), repli sur `PrestataireService.tarifHoraire`. */
  private formatPrestationServicePayload(p: {
    prestataireService?: {
      tarifHoraire?: unknown;
      service?: {
        id: string;
        libelle: string;
        tarifs?: string | null;
      } | null;
    } | null;
  }) {
    const ps = p.prestataireService;
    if (ps == null) return undefined;
    const cat = ps.service;
    const hourly = resolveHourlyTarifForPrestation(ps);
    return {
      id: cat?.id,
      libelle: cat?.libelle,
      tarifHoraire: hourly ?? undefined,
    };
  }
}
