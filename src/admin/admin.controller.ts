import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Logger,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { RolesGuard } from "../auth/guards/roles.guard.js";
import { Roles } from "../auth/decorators/roles.decorator.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "../auth/decorators/current-user.decorator.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { RetentionNotificationsService } from "../notifications/retention-notifications.service.js";
import { AppVersionService } from "../app-version/app-version.service.js";
import { FxRatesService } from "../fx-rates/fx-rates.service.js";
import { CommissionService } from "../commission/commission.service.js";
import { YasSmsService } from "../sms/yas-sms.service.js";
import { WalletsService } from "../wallets/wallets.service.js";
import { metaWithdrawalAmount } from "../wallets/withdrawal-meta.util.js";
import { SamirPayService } from "../samirpay/samirpay.service.js";
import { TouchpayService } from "../touchpay/touchpay.service.js";
import { PaydunyaService } from "../paydunya/paydunya.service.js";
import { withdrawModeFromWithdrawalMethod } from "../paydunya/paydunya-disburse.util.js";
import { AbonnementsService } from "../abonnements/abonnements.service.js";
import { AuthService } from "../auth/auth.service.js";
import { PointsService } from "../points/points.service.js";
import { DistributeGiftDto } from "../points/dto/distribute-gift.dto.js";
import { RegisterDto } from "../auth/dto/register.dto.js";
import { AdminRenouvelerAbonnementDto } from "../abonnements/dto/admin-renouveler-abonnement.dto.js";
import { PrestatairesService } from "../prestataires/prestataires.service.js";
import { AdminAuditService } from "./admin-audit.service.js";
import { AdminAuditInterceptor } from "./admin-audit.interceptor.js";
import { SuperviseursService } from "./superviseurs.service.js";
import { PrestatairesInternesService } from "./prestataires-internes.service.js";
import { LegalSettingsService } from "./legal-settings.service.js";
import { RhContratsService } from "./rh-contrats.service.js";
import type { RhContratPatchBody } from "./rh-contrats.service.js";
import { RhSalairesService } from "./rh-salaires.service.js";
import {
  normalizeSenegalMsisdn,
  samirOperatorFromWithdrawalMethod,
} from "../samirpay/samirpay-phone.util.js";
import { collapseDuplicateNameTokens } from "../common/display-name.util.js";
import {
  ParticulierStatut,
  PrestataireWalletStatut,
  Prisma,
  Role,
  ServiceAudience,
  StatutDocument,
  StatutEntrepriseDemande,
  StatutFactureEntreprise,
  StatutPrestation,
  StatutSouscriptionEntreprise,
  StatutVerificationPrestataire,
  TransactionType,
  WalletType,
  WithdrawalMethod,
  WithdrawalStatus,
} from "../../generated/prisma/client.js";

function withdrawalMethodLabel(method: WithdrawalMethod): string {
  switch (method) {
    case WithdrawalMethod.ORANGE_MONEY:
      return "Orange money";
    case WithdrawalMethod.WAVE:
      return "Wave";
    case WithdrawalMethod.FREE_MONEY:
      return "Free money";
    case WithdrawalMethod.RIB:
      return "Carte bancaire";
    default:
      return method;
  }
}

function statutPrestationLabelFr(statut: StatutPrestation): string {
  switch (statut) {
    case StatutPrestation.EN_ATTENTE:
      return "En attente";
    case StatutPrestation.ACCEPTEE:
      return "Acceptée";
    case StatutPrestation.REFUSEE:
      return "Refusée";
    case StatutPrestation.EN_COURS:
      return "En cours";
    case StatutPrestation.TERMINEE:
      return "Terminée";
    case StatutPrestation.ANNULEE:
      return "Annulée";
    case StatutPrestation.PAYEE:
      return "Payée";
    case StatutPrestation.EXPIREE:
      return "Expirée";
    default:
      return statut;
  }
}

/** Base sans migration `particuliers.statut` (P2022 ou message colonne statut). */
function isParticulierStatutMissingError(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (err.code === "P2022") return true;
  const msg = String((err as { message?: string }).message ?? "");
  return msg.includes("statut") && msg.toLowerCase().includes("particulier");
}

/** Select détail admin : wallet limité au solde (colonnes plafond/statut chargées à part si la migration est appliquée). */
function prestataireAdminDetailSelect() {
  return {
    id: true,
    nom: true,
    telephone: true,
    adresse: true,
    bio: true,
    avatarUrl: true,
    actif: true,
    statutVerification: true,
    points: true,
    createdAt: true,
    user: { select: { email: true, codeParrainage: true } },
    avis: { select: { note: true } },
    wallet: { select: { balance: true } },
    servicesProposes: {
      where: { actif: true },
      select: {
        id: true,
        service: { select: { libelle: true } },
      },
    },
    documents: {
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        fichierUrl: true,
        nomFichier: true,
        statut: true,
        motifRefus: true,
        updatedAt: true,
        typeDocument: {
          select: {
            code: true,
            libelle: true,
            obligatoire: true,
          },
        },
      },
    },
  } as const;
}

@Controller("admin")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("ADMIN")
@UseInterceptors(AdminAuditInterceptor)
export class AdminController {
  private readonly logger = new Logger(AdminController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly retention: RetentionNotificationsService,
    private readonly appVersion: AppVersionService,
    private readonly fxRates: FxRatesService,
    private readonly commission: CommissionService,
    private readonly wallets: WalletsService,
    private readonly samirpay: SamirPayService,
    private readonly touchpay: TouchpayService,
    private readonly paydunya: PaydunyaService,
    private readonly abonnements: AbonnementsService,
    private readonly auth: AuthService,
    private readonly points: PointsService,
    private readonly prestataires: PrestatairesService,
    private readonly audit: AdminAuditService,
    private readonly superviseurs: SuperviseursService,
    private readonly prestatairesInternes: PrestatairesInternesService,
    private readonly rhContrats: RhContratsService,
    private readonly rhSalaires: RhSalairesService,
    private readonly sms: YasSmsService,
    private readonly legalSettings: LegalSettingsService,
  ) {}

  @Get("rh/salaires")
  getRhSalaires(@Query("periode") periode?: string) {
    return this.rhSalaires.getStatus(periode);
  }

  @Post("rh/salaires/payer")
  payerRhSalaires(
    @CurrentUser() admin: CurrentUserPayload,
    @Body() body?: { periode?: string; force?: boolean },
  ) {
    return this.rhSalaires.payerTous({
      periode: body?.periode,
      force: body?.force === true,
      paidByUserId: admin?.userId ?? null,
    });
  }

  @Get("legal-settings")
  getLegalSettings() {
    return this.legalSettings.getSettings();
  }

  @Patch("legal-settings")
  updateLegalSettings(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      siege?: string;
      rccm?: string;
      ninea?: string;
      representant?: string;
      fonction?: string;
    },
  ) {
    return this.legalSettings.updateSettings(body ?? {}, admin?.userId ?? null);
  }

  @Get("prestataires-internes")
  listPrestatairesInternes(
    @Query("q") q?: string,
    @Query("actif") actifRaw?: string,
    @Query("serviceId") serviceId?: string,
  ) {
    const actif =
      actifRaw === "true" ? true : actifRaw === "false" ? false : undefined;
    return this.prestatairesInternes.list({
      q: q?.trim() || undefined,
      actif,
      serviceId: serviceId?.trim() || undefined,
    });
  }

  @Get("prestataires-internes/:id")
  getPrestataireInterne(@Param("id") id: string) {
    return this.prestatairesInternes.getById(id);
  }

  @Post("prestataires-internes")
  createPrestataireInterne(
    @Body()
    body: {
      displayName?: string;
      telephone?: string | null;
      serviceId?: string | null;
      quartier?: string | null;
      actif?: boolean;
    },
  ) {
    return this.prestatairesInternes.create(body);
  }

  @Patch("prestataires-internes/:id")
  updatePrestataireInterne(
    @Param("id") id: string,
    @Body()
    body: {
      displayName?: string;
      telephone?: string | null;
      serviceId?: string | null;
      quartier?: string | null;
      actif?: boolean;
    } & RhContratPatchBody,
  ) {
    return this.prestatairesInternes.update(id, body);
  }

  @Post("prestataires-internes/:id/contrat/generer")
  genererContratPrestataireInterne(@Param("id") id: string) {
    return this.rhContrats.generer("PRESTATAIRE_INTERNE", id);
  }

  @Post("prestataires-internes/:id/contrat/lien-signature")
  lienSignaturePrestataireInterne(@Param("id") id: string) {
    return this.rhContrats.creerLienSignature("PRESTATAIRE_INTERNE", id);
  }

  @Post("prestataires-internes/:id/contrat/upload-signe")
  uploadContratSignePrestataireInterne(
    @Param("id") id: string,
    @Body() body: { url?: string },
  ) {
    return this.rhContrats.uploadSigne("PRESTATAIRE_INTERNE", id, body ?? {});
  }

  @Post("prestataires-internes/:id/contrat/apposer-signature")
  apposerSignaturePrestataireInterne(@Param("id") id: string) {
    return this.rhContrats.apposerSignature("PRESTATAIRE_INTERNE", id);
  }

  @Delete("prestataires-internes/:id")
  deletePrestataireInterne(@Param("id") id: string) {
    return this.prestatairesInternes.remove(id);
  }

  @Get("superviseurs")
  listSuperviseurs(
    @Query("q") q?: string,
    @Query("actif") actifRaw?: string,
  ) {
    const actif =
      actifRaw === "true" ? true : actifRaw === "false" ? false : undefined;
    return this.superviseurs.list({
      q: q?.trim() || undefined,
      actif,
    });
  }

  @Get("superviseurs/:id")
  getSuperviseur(@Param("id") id: string) {
    return this.superviseurs.getById(id);
  }

  @Post("superviseurs")
  createSuperviseur(
    @Body()
    body: {
      displayName?: string;
      email?: string;
      telephone?: string | null;
      zones?: string[];
      actif?: boolean;
      startedAt?: string | null;
    },
  ) {
    return this.superviseurs.create(body);
  }

  @Patch("superviseurs/:id")
  updateSuperviseur(
    @Param("id") id: string,
    @Body()
    body: {
      displayName?: string;
      email?: string;
      telephone?: string | null;
      zones?: string[];
      actif?: boolean;
      startedAt?: string | null;
    } & RhContratPatchBody,
  ) {
    return this.superviseurs.update(id, body);
  }

  @Post("superviseurs/:id/contrat/generer")
  genererContratSuperviseur(@Param("id") id: string) {
    return this.rhContrats.generer("SUPERVISEUR", id);
  }

  @Post("superviseurs/:id/contrat/lien-signature")
  lienSignatureSuperviseur(@Param("id") id: string) {
    return this.rhContrats.creerLienSignature("SUPERVISEUR", id);
  }

  @Post("superviseurs/:id/contrat/upload-signe")
  uploadContratSigneSuperviseur(
    @Param("id") id: string,
    @Body() body: { url?: string },
  ) {
    return this.rhContrats.uploadSigne("SUPERVISEUR", id, body ?? {});
  }

  @Post("superviseurs/:id/contrat/apposer-signature")
  apposerSignatureSuperviseur(@Param("id") id: string) {
    return this.rhContrats.apposerSignature("SUPERVISEUR", id);
  }

  @Delete("superviseurs/:id")
  deleteSuperviseur(@Param("id") id: string) {
    return this.superviseurs.remove(id);
  }

  @Get("historique")
  listHistorique(
    @Query("page") pageRaw?: string,
    @Query("pageSize") pageSizeRaw?: string,
    @Query("q") q?: string,
    @Query("actorId") actorId?: string,
    @Query("method") method?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    const page = Math.max(1, Number(pageRaw) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(pageSizeRaw) || 30));
    return this.audit.list({
      page,
      pageSize,
      q: q?.trim() || undefined,
      actorId: actorId?.trim() || undefined,
      method: method?.trim()?.toUpperCase() || undefined,
      from: from?.trim() || undefined,
      to: to?.trim() || undefined,
    });
  }

  @Get("app-versions")
  listAppVersions() {
    return this.appVersion.listPolicies();
  }

  @Patch("app-versions/:platform")
  updateAppVersion(
    @Param("platform") platform: string,
    @Body()
    body: {
      minVersion?: string;
      latestVersion?: string;
      minBuildNumber?: number | null;
      storeUrl?: string | null;
      forceMessage?: string | null;
      softMessage?: string | null;
      enabled?: boolean;
    },
  ) {
    return this.appVersion.updatePolicy(platform, body ?? {});
  }

  @Get("fx-rates")
  getFxRates() {
    return this.fxRates.getAdminRates();
  }

  @Post("fx-rates/refresh-market")
  refreshFxMarket(@CurrentUser() admin: CurrentUserPayload) {
    return this.fxRates.refreshMarket(admin?.userId ?? null);
  }

  @Patch("fx-rates")
  updateFxRates(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      xofPerUsd?: number;
      xofPerEur?: number;
      eurPerUsd?: number;
      pair?: "eur_xof" | "usd_xof" | "eur_usd" | "usd_eur";
      useMarket?: boolean;
      appliedRate?: number;
    },
  ) {
    if (body?.pair) {
      return this.fxRates.updatePair(
        body.pair,
        {
          useMarket: body.useMarket,
          appliedRate: body.appliedRate,
        },
        admin?.userId ?? null,
      );
    }
    return this.fxRates.updateRates(body ?? {}, admin?.userId ?? null);
  }

  @Get("commission-settings")
  getCommissionSettings() {
    return this.commission.listServicesWithRates();
  }

  @Patch("commission-settings")
  async updateCommissionSettings(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      defaultRate?: number | string;
      serviceRates?: Array<{ serviceId: string; rate: number | string | null }>;
    },
  ) {
    await this.commission.updateSettings(body ?? {}, admin?.userId ?? null);
    return this.commission.listServicesWithRates();
  }

  @Get("me")
  async getAdminMe(@CurrentUser() admin: CurrentUserPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: admin.userId },
      select: {
        id: true,
        email: true,
        role: true,
        isAdministrateur: true,
        displayName: true,
        createdAt: true,
      },
    });
    if (!user || user.role !== "ADMIN") {
      throw new BadRequestException("Compte administrateur introuvable");
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      isAdministrateur: Boolean(user.isAdministrateur),
      displayName: user.displayName?.trim() || null,
      createdAt: user.createdAt.toISOString(),
    };
  }

  private async requireAdministrateur(admin: CurrentUserPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: admin.userId },
      select: { role: true, isAdministrateur: true },
    });
    if (!user || user.role !== "ADMIN" || !user.isAdministrateur) {
      throw new ForbiddenException(
        "Seuls les administrateurs peuvent gérer les utilisateurs du backoffice.",
      );
    }
  }

  @Get("utilisateurs")
  async listBackofficeUsers(@CurrentUser() admin: CurrentUserPayload) {
    await this.requireAdministrateur(admin);
    const rows = await this.prisma.user.findMany({
      where: { role: "ADMIN" },
      orderBy: [{ isAdministrateur: "desc" }, { createdAt: "asc" }],
      select: {
        id: true,
        email: true,
        displayName: true,
        isAdministrateur: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return {
      items: rows.map((row) => ({
        id: row.id,
        email: row.email,
        displayName: row.displayName?.trim() || null,
        isAdministrateur: Boolean(row.isAdministrateur),
        emailVerified: row.emailVerified,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      })),
    };
  }

  @Post("utilisateurs")
  async createBackofficeUser(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      email?: string;
      password?: string;
      displayName?: string;
    },
  ) {
    await this.requireAdministrateur(admin);
    const email = String(body?.email ?? "")
      .trim()
      .toLowerCase();
    const password = String(body?.password ?? "");
    const displayName = String(body?.displayName ?? "").trim();
    if (!email || !email.includes("@")) {
      throw new BadRequestException("Email invalide");
    }
    if (password.length < 8) {
      throw new BadRequestException(
        "Le mot de passe doit contenir au moins 8 caractères",
      );
    }
    const existing = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException("Un compte existe déjà avec cet email");
    }
    const bcrypt = await import("bcrypt");
    const passwordHash = await bcrypt.hash(password, 10);
    const codeParrainage = `ADM${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    const created = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        role: "ADMIN",
        isAdministrateur: false,
        displayName: displayName || null,
        emailVerified: true,
        codeParrainage,
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        isAdministrateur: true,
        emailVerified: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return {
      id: created.id,
      email: created.email,
      displayName: created.displayName?.trim() || null,
      isAdministrateur: false,
      emailVerified: created.emailVerified,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  @Delete("utilisateurs/:id")
  async deleteBackofficeUser(
    @CurrentUser() admin: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    await this.requireAdministrateur(admin);
    if (id === admin.userId) {
      throw new BadRequestException(
        "Vous ne pouvez pas supprimer votre propre compte.",
      );
    }
    const target = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, isAdministrateur: true },
    });
    if (!target || target.role !== "ADMIN") {
      throw new BadRequestException("Utilisateur backoffice introuvable");
    }
    if (target.isAdministrateur) {
      throw new BadRequestException(
        "Impossible de supprimer un compte administrateur.",
      );
    }
    await this.prisma.user.delete({ where: { id: target.id } });
    return { success: true };
  }

  @Get("points")
  listPoints() {
    return this.points.listBalances();
  }

  @Post("prestataires/:id/cadeaux")
  distributeGift(
    @Param("id") id: string,
    @Body() dto: DistributeGiftDto,
  ) {
    return this.points.distributeGift(id, dto.libelle, dto.points);
  }

  /**
   * KPIs dashboard admin:
   * - clients actifs = nb particuliers
   * - prestataires actifs = nb prestataires avec actif=true
   * - crédit = solde wallet général
   * - métiers = nb services enregistrés
   */
  @Get("stats")
  async getStats() {
    try {
      const [clientsActifs, prestatairesActifs, metiersCount, generalWallet] =
        await Promise.all([
          this.prisma.particulier.count({
            where: { statut: ParticulierStatut.ACTIF },
          }),
          this.prisma.prestataire.count({ where: { actif: true } }),
          this.prisma.service.count(),
          this.prisma.wallet.findFirst({
            where: { type: WalletType.GENERAL },
            select: { balance: true },
          }),
        ]);

      return {
        clientsActifs,
        prestatairesActifs,
        credit: generalWallet ? Number(generalWallet.balance) : 0,
        metiers: metiersCount,
      };
    } catch (err) {
      if (!isParticulierStatutMissingError(err)) throw err;
      this.logger.warn(
        "KPI clients : colonne particuliers.statut absente — repli sur email vérifié. Exécutez: npx prisma migrate deploy",
      );
      const [clientsActifs, prestatairesActifs, metiersCount, generalWallet] =
        await Promise.all([
          this.prisma.particulier.count({
            where: { user: { emailVerified: true } },
          }),
          this.prisma.prestataire.count({ where: { actif: true } }),
          this.prisma.service.count(),
          this.prisma.wallet.findFirst({
            where: { type: WalletType.GENERAL },
            select: { balance: true },
          }),
        ]);
      return {
        clientsActifs,
        prestatairesActifs,
        credit: generalWallet ? Number(generalWallet.balance) : 0,
        metiers: metiersCount,
      };
    }
  }

  /**
   * Notifications admin :
   * - générale : envoie une notification à tous les utilisateurs (PARTICULIER + PRESTATAIRE)
   * - ciblée : envoie une notification à un utilisateur (userId)
   */
  @Post("notifications/general")
  async createGeneralNotification(
    @Body()
    body: {
      title: string;
      body?: string;
      type?: string;
      data?: Record<string, unknown>;
      audience?: "TOUT" | "ALL" | "PARTICULIER" | "PRESTATAIRE";
    },
  ) {
    const title = String(body?.title ?? "").trim();
    if (!title) {
      throw new BadRequestException("title requis");
    }

    const audience = body?.audience ?? "TOUT";
    const roleFilter =
      audience === "PARTICULIER"
        ? { role: Role.PARTICULIER }
        : audience === "PRESTATAIRE"
          ? { role: Role.PRESTATAIRE }
          : { role: { in: [Role.PARTICULIER, Role.PRESTATAIRE] } };

    const users = await this.prisma.user.findMany({
      where: roleFilter,
      select: { id: true },
    });

    const sent = users.length;
    this.logger.log(
      `[FCM trace] admin POST notifications/general audience=${audience} destinataires=${sent} title="${title.slice(0, 80)}"`,
    );
    await Promise.all(
      users.map((u) =>
        this.notifications.sendToUser(u.id, {
          title,
          body: body.body ?? undefined,
          type: body.type ?? undefined,
          data: body.data,
        }),
      ),
    );

    this.logger.log(
      `[FCM trace] admin notifications/general terminé (sendToUser × ${sent})`,
    );
    return { ok: true, sent };
  }

  @Post("notifications/targeted")
  async createTargetedNotification(
    @Body()
    body: {
      userId: string;
      title: string;
      body?: string;
      type?: string;
      data?: Record<string, unknown>;
    },
  ) {
    const userId = String(body?.userId ?? "").trim();
    const title = String(body?.title ?? "").trim();
    if (!userId) throw new BadRequestException("userId requis");
    if (!title) throw new BadRequestException("title requis");

    this.logger.log(
      `[FCM trace] admin POST notifications/targeted userId=${userId} title="${title.slice(0, 80)}"`,
    );
    await this.notifications.sendToUser(userId, {
      title,
      body: body.body ?? undefined,
      type: body.type ?? undefined,
      data: body.data,
    });

    this.logger.log(
      `[FCM trace] admin notifications/targeted terminé userId=${userId}`,
    );
    return { ok: true };
  }

  /**
   * Campagne SMS (Yas) — audience rôle ou sélection d’utilisateurs.
   * message requis (tronqué à 160 car. côté Yas).
   */
  @Post("notifications/sms")
  async createSmsCampaign(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      message?: string;
      audience?: "TOUT" | "ALL" | "PARTICULIER" | "PRESTATAIRE" | "SELECTION";
      userIds?: string[];
    },
  ) {
    const message = String(body?.message ?? "").trim();
    if (!message) {
      throw new BadRequestException("message requis");
    }

    const audienceRaw = String(body?.audience ?? "TOUT").toUpperCase();
    const audience =
      audienceRaw === "ALL"
        ? "TOUT"
        : audienceRaw === "SELECTION" ||
            audienceRaw === "PARTICULIER" ||
            audienceRaw === "PRESTATAIRE" ||
            audienceRaw === "TOUT"
          ? audienceRaw
          : "TOUT";

    type Target = {
      userId: string;
      role: "PARTICULIER" | "PRESTATAIRE";
      name: string;
      phone: string;
    };
    const targets: Target[] = [];
    const seenPhones = new Set<string>();

    const pushTarget = (t: Target) => {
      const key = t.phone.replace(/\D/g, "");
      if (!key || seenPhones.has(key)) return;
      seenPhones.add(key);
      targets.push(t);
    };

    if (audience === "SELECTION") {
      const userIds = Array.isArray(body?.userIds)
        ? body.userIds.map((id) => String(id ?? "").trim()).filter(Boolean)
        : [];
      if (!userIds.length) {
        throw new BadRequestException("userIds requis pour une sélection");
      }
      const [particuliers, prestataires] = await Promise.all([
        this.prisma.particulier.findMany({
          where: { userId: { in: userIds } },
          select: {
            userId: true,
            prenom: true,
            nom: true,
            telephone: true,
          },
        }),
        this.prisma.prestataire.findMany({
          where: { userId: { in: userIds } },
          select: { userId: true, nom: true, telephone: true },
        }),
      ]);
      for (const p of particuliers) {
        if (!p.telephone?.trim()) continue;
        pushTarget({
          userId: p.userId,
          role: "PARTICULIER",
          name: `${p.prenom} ${p.nom}`.trim(),
          phone: p.telephone.trim(),
        });
      }
      for (const p of prestataires) {
        if (!p.telephone?.trim()) continue;
        pushTarget({
          userId: p.userId,
          role: "PRESTATAIRE",
          name: p.nom.trim(),
          phone: p.telephone.trim(),
        });
      }
    } else {
      const wantPart =
        audience === "TOUT" || audience === "PARTICULIER";
      const wantPrest =
        audience === "TOUT" || audience === "PRESTATAIRE";
      if (wantPart) {
        const rows = await this.prisma.particulier.findMany({
          where: {
            telephone: { not: null },
            NOT: { telephone: "" },
          },
          select: {
            userId: true,
            prenom: true,
            nom: true,
            telephone: true,
          },
        });
        for (const p of rows) {
          if (!p.telephone?.trim()) continue;
          pushTarget({
            userId: p.userId,
            role: "PARTICULIER",
            name: `${p.prenom} ${p.nom}`.trim(),
            phone: p.telephone.trim(),
          });
        }
      }
      if (wantPrest) {
        const rows = await this.prisma.prestataire.findMany({
          where: {
            telephone: { not: null },
            NOT: { telephone: "" },
          },
          select: { userId: true, nom: true, telephone: true },
        });
        for (const p of rows) {
          if (!p.telephone?.trim()) continue;
          pushTarget({
            userId: p.userId,
            role: "PRESTATAIRE",
            name: p.nom.trim(),
            phone: p.telephone.trim(),
          });
        }
      }
    }

    type RecipientRow = Target & {
      status: "PENDING" | "SENT" | "FAILED";
    };
    const recipients: RecipientRow[] = targets.map((t) => ({
      ...t,
      status: "PENDING" as const,
    }));

    // La campagne est créée tout de suite ; l'envoi se poursuit en arrière-plan
    // (des centaines de SMS dépasseraient le délai d'une requête HTTP).
    const campaign = await this.prisma.smsCampaign.create({
      data: {
        message,
        audience,
        sentCount: 0,
        skippedCount: 0,
        failedCount: 0,
        createdBy: admin?.userId ?? null,
        recipients,
      },
    });

    this.logger.log(
      `[SMS] campagne ${campaign.id} audience=${audience} lancée (${targets.length} destinataires)`,
    );

    if (targets.length) {
      void this.runSmsCampaign(campaign.id, message, recipients).catch((e) =>
        this.logger.error(
          `[SMS] campagne ${campaign.id} interrompue: ${
            e instanceof Error ? e.message : String(e)
          }`,
        ),
      );
    }

    return {
      ok: true,
      id: campaign.id,
      audience,
      async: true,
      sent: 0,
      failed: 0,
      skipped: 0,
      totalTargets: targets.length,
    };
  }

  /** Envoi en arrière-plan (concurrence limitée), progression enregistrée en base. */
  private async runSmsCampaign(
    campaignId: string,
    message: string,
    recipients: Array<{
      userId: string;
      role: string;
      name: string;
      phone: string;
      status: "PENDING" | "SENT" | "FAILED";
    }>,
  ) {
    const CONCURRENCY = 3;
    const FLUSH_EVERY = 10;
    let sentCount = 0;
    let failedCount = 0;
    let done = 0;
    let next = 0;

    const flush = async () => {
      await this.prisma.smsCampaign.update({
        where: { id: campaignId },
        data: { sentCount, failedCount, recipients },
      });
    };

    const worker = async () => {
      while (true) {
        const i = next;
        next += 1;
        if (i >= recipients.length) return;
        const r = recipients[i];
        let ok = false;
        try {
          ok = await this.sms.send(r.phone, message);
        } catch {
          ok = false;
        }
        r.status = ok ? "SENT" : "FAILED";
        if (ok) sentCount += 1;
        else failedCount += 1;
        done += 1;
        if (done % FLUSH_EVERY === 0) {
          await flush().catch(() => undefined);
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, recipients.length) }, worker),
    );
    await flush();
    this.logger.log(
      `[SMS] campagne ${campaignId} terminée sent=${sentCount} failed=${failedCount}`,
    );
  }

  @Get("notifications/sms")
  async listSmsCampaigns(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 50), 1), 100);
    const skip = Math.max(Number(offset ?? 0), 0);
    const [total, rows] = await Promise.all([
      this.prisma.smsCampaign.count(),
      this.prisma.smsCampaign.findMany({
        orderBy: { createdAt: "desc" },
        take,
        skip,
      }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        message: r.message,
        audience: r.audience,
        sentCount: r.sentCount,
        skippedCount: r.skippedCount,
        failedCount: r.failedCount,
        pendingCount: Array.isArray(r.recipients)
          ? (r.recipients as Array<{ status?: string }>).filter(
              (x) => x?.status === "PENDING",
            ).length
          : 0,
        createdBy: r.createdBy,
        createdAt: r.createdAt.toISOString(),
        recipients: r.recipients,
      })),
    };
  }

  /**
   * Liste admin des notifications envoyées (pour audit / support).
   * audience = "TOUT" | "PARTICULIER" | "PRESTATAIRE"
   */
  @Get("notifications")
  async listAdminNotifications(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
    @Query("audience") audience?: string,
    @Query("unreadOnly") unreadOnly?: string,
    @Query("type") type?: string,
    @Query("search") search?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 14), 1), 100);
    const skip = Math.max(Number(offset ?? 0), 0);

    const aud = (audience ?? "TOUT").toUpperCase();
    const roleFilter =
      aud === "PARTICULIER"
        ? { role: Role.PARTICULIER }
        : aud === "PRESTATAIRE"
          ? { role: Role.PRESTATAIRE }
          : aud === "ALL"
            ? { role: { in: [Role.PARTICULIER, Role.PRESTATAIRE] } }
            : { role: { in: [Role.PARTICULIER, Role.PRESTATAIRE] } };

    const q = search?.trim();

    const where: Prisma.NotificationWhereInput = {
      user: roleFilter,
      ...(unreadOnly === "true" ? { lu: false } : {}),
      ...(type?.trim() ? { type: type.trim() } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" } },
              { body: q ? { contains: q, mode: "insensitive" } : undefined },
              { type: { contains: q, mode: "insensitive" } },
              { user: { email: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.notification.count({ where }),
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take,
        skip,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              role: true,
              particulier: { select: { nom: true, prenom: true } },
              prestataire: { select: { nom: true } },
            },
          },
        },
      }),
    ]);

    return {
      total,
      items: rows.map((n) => {
        const u = n.user;
        const displayName =
          u.role === Role.PARTICULIER
            ? [u.particulier?.prenom, u.particulier?.nom]
                .filter(Boolean)
                .join(" ")
            : u.role === Role.PRESTATAIRE
              ? (u.prestataire?.nom ?? u.email)
              : u.email;

        return {
          id: n.id,
          createdAt: n.createdAt.toISOString(),
          lu: n.lu,
          title: n.title,
          body: n.body,
          type: n.type,
          userId: n.userId,
          userEmail: u.email,
          userRole: u.role,
          displayName,
        };
      }),
    };
  }

  /**
   * Tableau de bord admin (pilotage plateforme) :
   * KPI, finance, évolution, file « À traiter ».
   */
  @Get("dashboard")
  async getDashboard(@Query("months") months?: string) {
    const allowed = new Set([1, 3, 6, 12]);
    const parsed = Number(months ?? 6);
    const periodMonths = allowed.has(parsed) ? parsed : 6;

    const now = new Date();
    const start = new Date(
      now.getFullYear(),
      now.getMonth() - (periodMonths - 1),
      1,
      0,
      0,
      0,
      0,
    );
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    const [
      entreprisesActives,
      entreprisesTotal,
      superviseursActifs,
      superviseursTotal,
      prestatairesActifs,
      prestatairesTotal,
      demandesParticulierPeriode,
      demandesEntreprisePeriode,
      demandesEnCoursPart,
      demandesEnCoursEnt,
      demandesAttentePart,
      demandesAttenteEnt,
      prestationsTerminees,
      lignesPayees,
      facturesPayees,
      facturesOuvertes,
      souscriptionsRecues,
      evolutionPartRows,
      evolutionEntRows,
    ] = await Promise.all([
      this.prisma.entreprise.count({ where: { actif: true } }),
      this.prisma.entreprise.count(),
      this.prisma.entreprise.count({
        where: { actif: true, representant: { not: null } },
      }),
      this.prisma.entreprise.count({
        where: { representant: { not: null } },
      }),
      this.prisma.prestataire.count({ where: { actif: true } }),
      this.prisma.prestataire.count(),
      this.prisma.prestation.count({
        where: { createdAt: { gte: start, lt: end } },
      }),
      this.prisma.entrepriseDemande.count({
        where: { createdAt: { gte: start, lt: end } },
      }),
      this.prisma.prestation.count({
        where: {
          statut: {
            in: [
              StatutPrestation.ACCEPTEE,
              StatutPrestation.EN_COURS,
              StatutPrestation.TERMINEE,
            ],
          },
        },
      }),
      this.prisma.entrepriseDemande.count({
        where: { statut: StatutEntrepriseDemande.EN_COURS },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.EN_ATTENTE },
      }),
      this.prisma.entrepriseDemande.count({
        where: { statut: StatutEntrepriseDemande.EN_ATTENTE },
      }),
      this.prisma.prestation.count({
        where: {
          createdAt: { gte: start, lt: end },
          statut: {
            in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE],
          },
        },
      }),
      this.prisma.demandePrestation.findMany({
        where: {
          prestation: {
            createdAt: { gte: start, lt: end },
            statut: {
              in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE],
            },
          },
        },
        select: { prix: true },
      }),
      this.prisma.factureEntreprise.findMany({
        where: {
          statut: StatutFactureEntreprise.PAYEE,
          issuedAt: { gte: start, lt: end },
        },
        select: { amountHt: true, issuedAt: true },
      }),
      this.prisma.factureEntreprise.findMany({
        where: {
          statut: {
            in: [
              StatutFactureEntreprise.EN_ATTENTE,
              StatutFactureEntreprise.PARTIELLE,
              StatutFactureEntreprise.EN_RETARD,
            ],
          },
        },
        select: { amountTtc: true, amountPaid: true, statut: true },
      }),
      this.prisma.souscriptionEntreprise.count({
        where: {
          statut: {
            in: [
              StatutSouscriptionEntreprise.EN_ETUDE,
              StatutSouscriptionEntreprise.RECUE,
              StatutSouscriptionEntreprise.DOCS_DEMANDES,
              StatutSouscriptionEntreprise.CONTRAT_SIGNE,
            ],
          },
        },
      }),
      this.prisma.prestation.findMany({
        where: { createdAt: { gte: start, lt: end } },
        select: { createdAt: true },
      }),
      this.prisma.entrepriseDemande.findMany({
        where: { createdAt: { gte: start, lt: end } },
        select: { createdAt: true },
      }),
    ]);

    const commissionSettings = await this.commission.getSettings();
    const commissionRate = commissionSettings.defaultRate;

    const caParticuliers = lignesPayees.reduce(
      (sum, row) => sum + (row.prix != null ? Number(row.prix) : 0),
      0,
    );
    const caEntreprises = facturesPayees.reduce(
      (sum, row) => sum + Number(row.amountHt),
      0,
    );
    const chiffreAffairesHt = Math.round(caParticuliers + caEntreprises);

    // Commissions réalisées = SUM(meta.fee) des encaissements PRESTATION (wallet GENERAL).
    const generalWallet = await this.prisma.wallet.findFirst({
      where: { type: WalletType.GENERAL },
      select: { id: true },
    });
    const prestationFeeRows = generalWallet
      ? await this.prisma.walletTransaction.findMany({
          where: {
            walletId: generalWallet.id,
            type: TransactionType.PRESTATION,
            createdAt: { gte: start, lt: end },
          },
          select: { createdAt: true, meta: true },
        })
      : [];
    const feeFromMeta = (meta: unknown): number => {
      const m = meta as { fee?: unknown } | null;
      const n = m && typeof m.fee === "number" ? m.fee : Number(m?.fee);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const commissions = Math.round(
      prestationFeeRows.reduce((sum, row) => sum + feeFromMeta(row.meta), 0),
    );

    let facturesEnAttenteMontant = 0;
    let facturesEnAttenteCount = 0;
    let facturesEnRetardCount = 0;
    for (const f of facturesOuvertes) {
      const reste = Math.max(0, Number(f.amountTtc) - Number(f.amountPaid));
      if (reste <= 0) continue;
      facturesEnAttenteMontant += reste;
      facturesEnAttenteCount += 1;
      if (f.statut === StatutFactureEntreprise.EN_RETARD) {
        facturesEnRetardCount += 1;
      }
    }
    facturesEnAttenteMontant = Math.round(facturesEnAttenteMontant);

    const demandesPeriode =
      demandesParticulierPeriode + demandesEntreprisePeriode;
    const demandesEnCours = demandesEnCoursPart + demandesEnCoursEnt;
    const demandesAAffecter = demandesAttentePart + demandesAttenteEnt;

    const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;
    const demandesByMonth = new Map<string, number>();
    const caByMonth = new Map<string, number>();

    for (const row of evolutionPartRows) {
      const k = monthKey(row.createdAt);
      demandesByMonth.set(k, (demandesByMonth.get(k) ?? 0) + 1);
    }
    for (const row of evolutionEntRows) {
      const k = monthKey(row.createdAt);
      demandesByMonth.set(k, (demandesByMonth.get(k) ?? 0) + 1);
    }

    const prestationsPayeesDetail = await this.prisma.prestation.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        statut: {
          in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE],
        },
      },
      select: {
        createdAt: true,
        lignes: { select: { prix: true } },
      },
    });

    for (const p of prestationsPayeesDetail) {
      const k = monthKey(p.createdAt);
      const montant = p.lignes.reduce(
        (s, l) => s + (l.prix != null ? Number(l.prix) : 0),
        0,
      );
      caByMonth.set(k, (caByMonth.get(k) ?? 0) + montant);
    }
    for (const f of facturesPayees) {
      const k = monthKey(f.issuedAt);
      caByMonth.set(k, (caByMonth.get(k) ?? 0) + Number(f.amountHt));
    }

    const commissionsByMonth = new Map<string, number>();
    for (const row of prestationFeeRows) {
      const k = monthKey(row.createdAt);
      commissionsByMonth.set(
        k,
        (commissionsByMonth.get(k) ?? 0) + feeFromMeta(row.meta),
      );
    }

    const labels: string[] = [];
    const demandesSeries: number[] = [];
    const caSeries: number[] = [];
    const commissionsSeries: number[] = [];

    for (let i = 0; i < periodMonths; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
      const k = monthKey(d);
      const ca = Math.round(caByMonth.get(k) ?? 0);
      labels.push(
        d.toLocaleString("fr-FR", { month: "short" }).replace(".", ""),
      );
      demandesSeries.push(demandesByMonth.get(k) ?? 0);
      caSeries.push(ca);
      commissionsSeries.push(Math.round(commissionsByMonth.get(k) ?? 0));
    }

    return {
      periodMonths,
      periodLabel:
        periodMonths === 1
          ? "le mois en cours"
          : `${periodMonths} derniers mois`,
      kpis: {
        entreprisesActives,
        entreprisesTotal,
        superviseursActifs,
        superviseursTotal,
        prestatairesActifs,
        prestatairesTotal,
        demandesPeriode,
        demandesEnCours,
        demandesAAffecter,
      },
      finance: {
        prestationsTerminees,
        chiffreAffairesHt,
        commissions,
        commissionRate,
        facturesEnAttenteMontant,
        facturesEnAttenteCount,
        facturesEnRetardCount,
      },
      aTraiter: {
        demandesAAffecter,
        facturesEnRetard: facturesEnRetardCount,
        souscriptionsRecues,
      },
      evolution: {
        labels,
        demandes: demandesSeries,
        chiffreAffaires: caSeries,
        commissions: commissionsSeries,
      },
      badges: {
        demandes: demandesAAffecter,
        facturation: facturesEnRetardCount,
        souscriptions: souscriptionsRecues,
      },
    };
  }

  /**
   * Evolution mensuelle cumulée sur N mois
   * - prestataires (vert)
   * - clients (jaune)
   */
  @Get("evolution")
  async getEvolution(@Query("months") months?: string) {
    const allowed = new Set([1, 3, 6, 12]);
    const parsed = Number(months ?? 12);
    const periodMonths = allowed.has(parsed) ? parsed : 12;

    const now = new Date();
    const start = new Date(
      now.getFullYear(),
      now.getMonth() - (periodMonths - 1),
      1,
    );
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);

    const [baseClients, basePrestataires, clientRows, prestataireRows] =
      await Promise.all([
        this.prisma.particulier.count({ where: { createdAt: { lt: start } } }),
        this.prisma.prestataire.count({ where: { createdAt: { lt: start } } }),
        this.prisma.particulier.findMany({
          where: { createdAt: { gte: start, lt: end } },
          select: { createdAt: true },
        }),
        this.prisma.prestataire.findMany({
          where: { createdAt: { gte: start, lt: end } },
          select: { createdAt: true },
        }),
      ]);

    const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;
    const clientNewByMonth = new Map<string, number>();
    const prestataireNewByMonth = new Map<string, number>();

    for (const row of clientRows) {
      const k = monthKey(row.createdAt);
      clientNewByMonth.set(k, (clientNewByMonth.get(k) ?? 0) + 1);
    }
    for (const row of prestataireRows) {
      const k = monthKey(row.createdAt);
      prestataireNewByMonth.set(k, (prestataireNewByMonth.get(k) ?? 0) + 1);
    }

    const labels: string[] = [];
    const clients: number[] = [];
    const prestataires: number[] = [];

    let runningClients = baseClients;
    let runningPrestataires = basePrestataires;

    for (let i = 0; i < periodMonths; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
      const k = monthKey(d);
      runningClients += clientNewByMonth.get(k) ?? 0;
      runningPrestataires += prestataireNewByMonth.get(k) ?? 0;

      labels.push(
        d.toLocaleString("fr-FR", { month: "short" }).replace(".", ""),
      );
      clients.push(runningClients);
      prestataires.push(runningPrestataires);
    }

    return {
      months: periodMonths,
      labels,
      clients,
      prestataires,
    };
  }

  /**
   * Soldes / cumulés pour l’écran admin Wallet.
   *
   * Modèle caisse maître :
   * - Tout encaissement (prestation brut, abo prestataire, abo entreprise)
   *   crédite le wallet GENERAL.
   * - La part prestataire est aussi créditée sur son wallet (allocation).
   * - Un retrait prestataire débite les deux wallets.
   *
   * Snapshot :
   * - totalSolde = balance(GENERAL)  ← KPI « Total solde »
   * - soldePrestataire = Σ balance(PRESTATAIRE)
   *
   * Cumuls :
   * - totalAbonnementsPrestataire = SUM ABONNEMENT GENERAL sans source entreprise
   * - abonnementsEntreprise = SUM(paiements_entreprises.amount)
   * - commissionMilleService = SUM(meta.fee) des PRESTATION GENERAL
   * - walletMilleServices = commission + abo prestataire + abo entreprise
   * - totalRetire = SUM(retraits TRAITE) + SUM(RETRAIT_PLATEFORME)
   */
  @Get("wallet/summary")
  async getWalletSummary() {
    const generalWallet = await this.prisma.wallet.findFirst({
      where: { type: WalletType.GENERAL },
      select: { id: true, balance: true },
    });
    const generalId = generalWallet?.id ?? null;

    const [
      prestataireAgg,
      aboRows,
      prestationGeneralRows,
      abonnementsEntreprise,
      withdrawalTraites,
      retraitsPlateforme,
    ] = await Promise.all([
      this.prisma.wallet.aggregate({
        where: { type: WalletType.PRESTATAIRE },
        _sum: { balance: true },
      }),
      generalId
        ? this.prisma.walletTransaction.findMany({
            where: {
              walletId: generalId,
              type: TransactionType.ABONNEMENT,
            },
            select: { amount: true, meta: true },
          })
        : Promise.resolve([]),
      generalId
        ? this.prisma.walletTransaction.findMany({
            where: {
              walletId: generalId,
              type: TransactionType.PRESTATION,
            },
            select: { amount: true, meta: true },
          })
        : Promise.resolve([]),
      this.prisma.paiementEntreprise.aggregate({
        _sum: { amount: true },
      }),
      this.prisma.withdrawalRequest.findMany({
        where: { status: WithdrawalStatus.TRAITE },
        select: { meta: true },
      }),
      this.prisma.walletTransaction.aggregate({
        where: {
          type: {
            in: [TransactionType.RETRAIT_PLATEFORME, TransactionType.SALAIRE_RH],
          },
        },
        _sum: { amount: true },
      }),
    ]);

    const soldeMilleServices = generalWallet
      ? Number(generalWallet.balance)
      : 0;
    const soldePrestataire = Number(prestataireAgg._sum.balance ?? 0);
    /** Total solde = wallet général uniquement. */
    const totalSolde = soldeMilleServices;

    let totalAbonnementsPrestataire = 0;
    for (const row of aboRows) {
      const meta =
        row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
          ? (row.meta as Record<string, unknown>)
          : null;
      if (meta?.source === "entreprise") continue;
      totalAbonnementsPrestataire += Number(row.amount);
    }
    totalAbonnementsPrestataire =
      Math.round(totalAbonnementsPrestataire * 100) / 100;

    const totalAbonnementsEntreprise = Number(
      abonnementsEntreprise._sum.amount ?? 0,
    );

    let totalCommissionMilleService = 0;
    for (const row of prestationGeneralRows) {
      const meta =
        row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
          ? (row.meta as Record<string, unknown>)
          : null;
      const fee = meta?.fee;
      if (typeof fee === "number" && Number.isFinite(fee)) {
        totalCommissionMilleService += fee;
      } else {
        // Anciennes écritures : amount = fee uniquement.
        totalCommissionMilleService += Number(row.amount);
      }
    }
    totalCommissionMilleService =
      Math.round(totalCommissionMilleService * 100) / 100;

    const retraitPrestataires = withdrawalTraites.reduce((s, r) => {
      const amount = metaWithdrawalAmount(r.meta);
      return amount != null ? s + amount : s;
    }, 0);
    const retraitPlateforme = Number(retraitsPlateforme._sum.amount ?? 0);
    const totalRetire =
      Math.round((retraitPrestataires + retraitPlateforme) * 100) / 100;

    /** Part plateforme : commissions + tous les abonnements. */
    const walletMilleServices =
      Math.round(
        (totalCommissionMilleService +
          totalAbonnementsPrestataire +
          totalAbonnementsEntreprise) *
          100,
      ) / 100;

    return {
      totalSolde,
      walletMilleServices,
      totalAbonnementsPrestataire,
      abonnementsEntreprise: totalAbonnementsEntreprise,
      commissionMilleService: totalCommissionMilleService,
      soldePrestataire,
      totalRetire,
      soldeMilleServices,
      credit: soldeMilleServices,
      soldesPrestataires: soldePrestataire,
      retraitTotal: totalRetire,
      retraitPrestataires,
      retraitPlateforme,
    };
  }

  /** Prestataire utilisé pour les versements (PAYMENT_PROVIDER ou premier configuré). */
  private payoutProvider(): "paydunya" | "touchpay" | "samirpay" {
    const forced = process.env.PAYMENT_PROVIDER?.trim().toLowerCase();
    const touchOk = !!(
      process.env.TOUCHPAY_API_LOGIN?.trim() &&
      process.env.TOUCHPAY_PARTNER_ID?.trim()
    );
    const pdOk = this.paydunya.isConfigured();
    if (forced === "paydunya" && pdOk) return "paydunya";
    if (forced === "touchpay" && touchOk) return "touchpay";
    if (forced === "samirpay") return "samirpay";
    if (touchOk) return "touchpay";
    if (pdOk) return "paydunya";
    return "samirpay";
  }

  /** Envoie un versement mobile money via le prestataire actif. */
  private async pushPayout(p: {
    phone: string;
    method: WithdrawalMethod;
    amount: number;
    reference: string;
  }): Promise<{
    outcome: "success" | "pending" | "failed";
    transactionId?: string;
    disburseToken?: string;
    responseText?: string;
    provider: "paydunya" | "touchpay" | "samirpay";
  }> {
    const provider = this.payoutProvider();
    if (provider === "paydunya") {
      const wm = withdrawModeFromWithdrawalMethod(p.method);
      if (!wm) {
        throw new BadRequestException(
          "PayDunya ne prend pas en charge ce moyen (ex. carte bancaire).",
        );
      }
      const r = await this.paydunya.disbursePush({
        account_alias: p.phone,
        amountFcfa: p.amount,
        withdraw_mode: wm,
        disburse_id: p.reference,
      });
      return {
        outcome: r.outcome,
        transactionId: r.transactionId,
        disburseToken: r.disburseToken,
        responseText: r.responseText,
        provider,
      };
    }
    if (provider === "touchpay") {
      const r = await this.touchpay.cashIn({
        partnerTransactionId: p.reference,
        recipientPhone: p.phone,
        amountFcfa: p.amount,
      });
      return {
        outcome: r.outcome,
        transactionId: r.transactionId,
        disburseToken: p.reference,
        responseText: r.message,
        provider,
      };
    }
    const operator = samirOperatorFromWithdrawalMethod(p.method);
    if (!operator) {
      throw new BadRequestException("Moyen de versement non pris en charge");
    }
    const r = await this.samirpay.cashOut({
      phoneNumber: p.phone,
      operatorName: operator,
      amountFcfa: p.amount,
      reference: p.reference,
    });
    return { ...r, provider };
  }

  /**
   * Retrait depuis le wallet général Mille Services (après virement manuel).
   * Enregistre une écriture `RETRAIT_PLATEFORME` et diminue le solde.
   */
  @Post("wallet/general/withdraw")
  async withdrawGeneralWallet(
    @CurrentUser() admin: CurrentUserPayload,
    @Body()
    body: {
      amount?: number;
      payoutMethod?: WithdrawalMethod;
      note?: string;
      /** Si true : envoi immédiat via le prestataire de paiement actif (sinon enregistrement manuel après virement). */
      payWithPaydunya?: boolean;
      payWithSamirPay?: boolean;
      /** Téléphone bénéficiaire (9 chiffres SN sans +221) — requis si envoi automatique. */
      accountAlias?: string;
    },
  ) {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException("Montant invalide");
    }

    if (body.payWithSamirPay === true || body.payWithPaydunya === true) {
      if (
        body.payoutMethod == null ||
        !Object.values(WithdrawalMethod).includes(body.payoutMethod)
      ) {
        throw new BadRequestException(
          "Moyen de paiement requis pour un envoi automatique",
        );
      }
      const operator = samirOperatorFromWithdrawalMethod(body.payoutMethod);
      if (!operator) {
        throw new BadRequestException(
          "Ce moyen n’est pas pris en charge pour un envoi automatique (ex. carte bancaire). Choisissez Orange Money, Wave ou Free Money, ou désactivez l’envoi automatique.",
        );
      }
      const rawPhone = String(body.accountAlias ?? "").trim();
      if (!rawPhone) {
        throw new BadRequestException(
          "Numéro de téléphone du bénéficiaire requis pour l’envoi automatique",
        );
      }
      const phone = normalizeSenegalMsisdn(rawPhone);
      if (!phone) {
        throw new BadRequestException(
          "Numéro mobile invalide (attendu : mobile Sénégal, ex. 77 123 45 67)",
        );
      }
      const reference = `gw-${admin.userId}-${String(Date.now())}`;
      let push: Awaited<ReturnType<AdminController["pushPayout"]>>;
      try {
        push = await this.pushPayout({
          phone,
          method: body.payoutMethod,
          amount,
          reference,
        });
      } catch (e) {
        if (e instanceof ServiceUnavailableException) throw e;
        const msg = e instanceof Error ? e.message : "Erreur lors du versement";
        throw new BadRequestException(msg);
      }
      if (push.outcome === "pending") {
        throw new BadRequestException(
          "Transaction en attente de confirmation opérateur. Le solde n’a pas été débité — réessayez plus tard ou utilisez l’enregistrement manuel.",
        );
      }
      if (push.outcome === "failed") {
        throw new BadRequestException(
          push.responseText ?? "Versement refusé",
        );
      }
      await this.wallets.debitGeneralWallet({
        amount,
        createdByUserId: admin.userId,
        meta: {
          payoutMethod: body.payoutMethod,
          note: body.note?.trim() || undefined,
          payoutProvider: push.provider,
          samirpayDisburse: push.provider === "samirpay" ? true : undefined,
          samirpayTransactionId: push.transactionId,
          samirpayReference: push.disburseToken,
          paydunyaDisburse: push.provider === "paydunya" ? true : undefined,
          paydunyaTransactionId:
            push.provider === "paydunya" ? push.transactionId : undefined,
          paydunyaDisburseToken:
            push.provider === "paydunya" ? push.disburseToken : undefined,
        },
      });
      return {
        ok: true as const,
        provider: push.provider,
        samirpay: push.provider === "samirpay" ? (true as const) : undefined,
        paydunya: push.provider === "paydunya" ? (true as const) : undefined,
      };
    }

    await this.wallets.debitGeneralWallet({
      amount,
      createdByUserId: admin.userId,
      meta: {
        payoutMethod: body.payoutMethod ?? undefined,
        note: body.note?.trim() || undefined,
      },
    });
    return { ok: true as const };
  }

  /** Demandes de retrait (admin) : en attente, acceptées et rejetées. */
  @Get("wallet/withdrawal-requests")
  async listWithdrawalRequests(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 14), 1), 100);
    const skip = Math.max(Number(offset ?? 0), 0);
    const [total, rows] = await Promise.all([
      this.prisma.withdrawalRequest.count({}),
      this.prisma.withdrawalRequest.findMany({
        orderBy: { createdAt: "desc" },
        take,
        skip,
        include: {
          prestataire: { select: { id: true, nom: true, telephone: true } },
        },
      }),
    ]);
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        date: r.createdAt.toISOString(),
        prestataireId: r.prestataireId,
        prestataireNom: collapseDuplicateNameTokens(r.prestataire.nom),
        prestataireTelephone: r.prestataire.telephone,
        montant: metaWithdrawalAmount(r.meta),
        wallet: withdrawalMethodLabel(r.method),
        method: r.method,
        status: r.status,
      })),
    };
  }

  @Patch("wallet/withdrawal-requests/:id")
  async decisionWithdrawalRequest(
    @Param("id") id: string,
    @Body()
    body: {
      decision?: string;
      /** Moyen utilisé par l’admin pour effectuer le versement (modal Paiement). */
      payoutMethod?: WithdrawalMethod;
      /** Si true : envoi automatique puis débit wallet (ou attente si pending). */
      payWithPaydunya?: boolean;
      payWithSamirPay?: boolean;
      /** Surcharge du numéro (sinon téléphone du profil prestataire). */
      accountAlias?: string;
    },
  ) {
    const decision = body.decision;
    if (decision !== "accept" && decision !== "reject") {
      throw new BadRequestException("decision invalide (accept ou reject)");
    }
    const row = await this.prisma.withdrawalRequest.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        prestataireId: true,
        meta: true,
        method: true,
      },
    });
    if (!row) {
      throw new BadRequestException("Demande introuvable");
    }
    if (row.status !== WithdrawalStatus.EN_ATTENTE) {
      throw new BadRequestException("Cette demande a déjà été traitée");
    }
    if (decision === "reject") {
      await this.prisma.withdrawalRequest.update({
        where: { id: row.id },
        data: { status: WithdrawalStatus.REFUSE },
      });
      return { ok: true, status: WithdrawalStatus.REFUSE };
    }
    if (
      body.payoutMethod != null &&
      !Object.values(WithdrawalMethod).includes(body.payoutMethod)
    ) {
      throw new BadRequestException("Moyen de paiement invalide");
    }

    const effectiveMethod =
      body.payoutMethod != null ? body.payoutMethod : row.method;

    const metaBase =
      row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
        ? { ...(row.meta as Record<string, unknown>) }
        : {};

    if (body.payWithSamirPay === true || body.payWithPaydunya === true) {
      const operator = samirOperatorFromWithdrawalMethod(effectiveMethod);
      if (!operator) {
        throw new BadRequestException(
          "Ce moyen n’est pas pris en charge pour un envoi automatique (ex. carte bancaire). Choisissez Orange Money, Wave ou Free Money, ou validez sans envoi automatique.",
        );
      }
      const amount = metaWithdrawalAmount(row.meta);
      if (amount == null || amount <= 0) {
        throw new BadRequestException("Montant de la demande invalide");
      }
      const wallet = await this.prisma.wallet.findUnique({
        where: { prestataireId: row.prestataireId },
        select: { id: true, balance: true },
      });
      if (!wallet) {
        throw new BadRequestException("Wallet du prestataire introuvable");
      }
      const bal = Number(wallet.balance);
      if (amount > bal) {
        throw new BadRequestException(
          "Solde insuffisant pour valider ce montant",
        );
      }
      const prestataire = await this.prisma.prestataire.findUnique({
        where: { id: row.prestataireId },
        select: { telephone: true },
      });
      const rawPhone = String(
        body.accountAlias ?? prestataire?.telephone ?? "",
      ).trim();
      if (!rawPhone) {
        throw new BadRequestException(
          "Numéro de téléphone du prestataire manquant : complétez le profil ou saisissez le numéro pour l’envoi automatique.",
        );
      }
      const phone = normalizeSenegalMsisdn(rawPhone);
      if (!phone) {
        throw new BadRequestException(
          "Numéro mobile invalide (attendu : mobile Sénégal)",
        );
      }
      const reference = `wr-${row.id}`;
      let push: Awaited<ReturnType<AdminController["pushPayout"]>>;
      try {
        push = await this.pushPayout({
          phone,
          method: effectiveMethod,
          amount,
          reference,
        });
      } catch (e) {
        if (e instanceof ServiceUnavailableException) throw e;
        const msg = e instanceof Error ? e.message : "Erreur versement";
        throw new BadRequestException(msg);
      }
      if (push.outcome === "pending") {
        metaBase.adminPayoutMethod = effectiveMethod;
        metaBase.payoutProvider = push.provider;
        metaBase.samirpayReference = push.disburseToken;
        metaBase.samirpayPendingAt = new Date().toISOString();
        metaBase.samirpayDisburseId = reference;
        if (push.provider === "paydunya") {
          // Clés lues par le webhook /webhooks/paydunya/disburse
          metaBase.paydunyaDisburseToken = push.disburseToken;
          metaBase.paydunyaPendingAt = metaBase.samirpayPendingAt;
          metaBase.paydunyaDisburseId = reference;
        }
        await this.prisma.withdrawalRequest.update({
          where: { id: row.id },
          data: {
            meta: metaBase as Prisma.InputJsonValue,
          },
        });
        return {
          ok: true,
          status: WithdrawalStatus.EN_ATTENTE,
          paydunyaStatus: "pending" as const,
          samirpayStatus: "pending" as const,
          provider: push.provider,
          message:
            "Transaction en cours chez l’opérateur. Le wallet n’est pas débité tant que le succès n’est pas confirmé. Réessayez la validation plus tard.",
        };
      }
      if (push.outcome === "failed") {
        throw new BadRequestException(
          push.responseText ?? "Versement refusé",
        );
      }
      metaBase.adminPayoutMethod = effectiveMethod;
      metaBase.adminProcessedAt = new Date().toISOString();
      metaBase.payoutProvider = push.provider;
      metaBase.samirpayDisburse = true;
      metaBase.samirpayTransactionId = push.transactionId;
      metaBase.samirpayReference = push.disburseToken;
      if (push.provider === "paydunya") {
        metaBase.paydunyaDisburse = true;
        metaBase.paydunyaTransactionId = push.transactionId;
        metaBase.paydunyaDisburseToken = push.disburseToken;
      }
      const metaPayloadPay = metaBase as Prisma.InputJsonValue;
      await this.prisma.$transaction(async (tx) => {
        await this.wallets.debitPrestataireAndGeneral({
          tx,
          prestataireId: row.prestataireId,
          amount,
          meta: {
            withdrawalRequestId: row.id,
            payoutMethod: effectiveMethod,
            payoutProvider: push.provider,
            samirpayDisburse: true,
            samirpayTransactionId: push.transactionId,
          },
        });
        await tx.withdrawalRequest.update({
          where: { id: row.id },
          data: {
            status: WithdrawalStatus.TRAITE,
            meta: metaPayloadPay,
          },
        });
      });
      return {
        ok: true,
        status: WithdrawalStatus.TRAITE,
        paydunyaStatus: "success" as const,
        samirpayStatus: "success" as const,
        provider: push.provider,
      };
    }

    if (body.payoutMethod != null) {
      metaBase.adminPayoutMethod = body.payoutMethod;
    }
    metaBase.adminProcessedAt = new Date().toISOString();
    const metaPayload = metaBase as Prisma.InputJsonValue;

    const amount = metaWithdrawalAmount(row.meta);
    if (amount != null && amount > 0) {
      await this.prisma.$transaction(async (tx) => {
        await this.wallets.debitPrestataireAndGeneral({
          tx,
          prestataireId: row.prestataireId,
          amount,
          meta: {
            withdrawalRequestId: row.id,
            payoutMethod: effectiveMethod,
          },
        });
        await tx.withdrawalRequest.update({
          where: { id: row.id },
          data: {
            status: WithdrawalStatus.TRAITE,
            meta: metaPayload,
          },
        });
      });
    } else {
      await this.prisma.withdrawalRequest.update({
        where: { id: row.id },
        data: {
          status: WithdrawalStatus.TRAITE,
          meta: metaPayload,
        },
      });
    }
    return { ok: true, status: WithdrawalStatus.TRAITE };
  }

  /**
   * Liste mixte des transactions dashboard:
   * - paiements de prestations (wallet général)
   * - paiements d'abonnements prestataires (wallet général)
   * - retraits des prestataires (demandes de retrait)
   */
  @Get("transactions")
  async getTransactions(@Query("limit") limit?: string) {
    const take = Math.min(Math.max(Number(limit ?? 20), 1), 100);

    const generalWallet = await this.prisma.wallet.findFirst({
      where: { type: WalletType.GENERAL },
      select: { id: true },
    });

    const [walletRows, withdrawalRows] = await Promise.all([
      generalWallet
        ? this.prisma.walletTransaction.findMany({
            where: {
              walletId: generalWallet.id,
              type: {
                in: [
                  TransactionType.PRESTATION,
                  TransactionType.ABONNEMENT,
                  TransactionType.RETRAIT_PLATEFORME,
                ],
              },
            },
            take,
            orderBy: { createdAt: "desc" },
            include: {
              prestation: {
                select: {
                  prestataire: { select: { nom: true } },
                },
              },
              abonnement: {
                select: {
                  prestataire: { select: { nom: true } },
                },
              },
              offre: { select: { libelle: true } },
            },
          })
        : Promise.resolve([]),
      this.prisma.withdrawalRequest.findMany({
        take,
        orderBy: { createdAt: "desc" },
        include: {
          prestataire: { select: { nom: true } },
        },
      }),
    ]);

    const walletTxs = walletRows.map((row) => {
      if (row.type === TransactionType.RETRAIT_PLATEFORME) {
        const meta =
          row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
            ? (row.meta as Record<string, unknown>)
            : null;
        const pm = meta?.payoutMethod;
        const walletLab =
          pm != null &&
          typeof pm === "string" &&
          Object.values(WithdrawalMethod).includes(pm as WithdrawalMethod)
            ? withdrawalMethodLabel(pm as WithdrawalMethod)
            : "—";
        return {
          id: row.id,
          date: row.createdAt,
          prestataireNom: "Retrait plateforme",
          montant: Number(row.amount),
          wallet: walletLab,
          statut: "Retrait",
          category: "RETRAIT_PLATEFORME" as const,
        };
      }
      if (row.type === TransactionType.ABONNEMENT) {
        const nom = collapseDuplicateNameTokens(
          row.abonnement?.prestataire?.nom ?? "Prestataire",
        );
        const offreLib = row.offre?.libelle?.trim();
        const prestataireNom = offreLib
          ? `${nom} — Abonnement (${offreLib})`
          : `${nom} — Abonnement`;
        return {
          id: row.id,
          date: row.createdAt,
          prestataireNom,
          montant: Number(row.amount),
          wallet: "Wallet Général",
          statut: "Depot",
          category: "PAIEMENT_ABONNEMENT" as const,
        };
      }
      return {
        id: row.id,
        date: row.createdAt,
        prestataireNom: collapseDuplicateNameTokens(
          row.prestation?.prestataire?.nom ?? "Prestataire",
        ),
        montant: Number(row.amount),
        wallet: "Wallet Général",
        statut: "Depot",
        category: "PAIEMENT_PRESTATION" as const,
      };
    });

    const withdrawals = withdrawalRows.map((row) => ({
      id: row.id,
      date: row.createdAt,
      prestataireNom: collapseDuplicateNameTokens(
        row.prestataire?.nom ?? "Prestataire",
      ),
      montant: metaWithdrawalAmount(row.meta),
      wallet:
        row.method === "ORANGE_MONEY"
          ? "Orange Money"
          : row.method === "FREE_MONEY"
            ? "Free Money"
            : row.method === "RIB"
              ? "RIB"
              : "Wave",
      statut:
        row.status === WithdrawalStatus.TRAITE
          ? "Retrait"
          : row.status === WithdrawalStatus.REFUSE
            ? "Refuse"
            : "En attente",
      category: "RETRAIT_PRESTATAIRE" as const,
    }));

    return [...walletTxs, ...withdrawals]
      .sort((a, b) => b.date.getTime() - a.date.getTime())
      .slice(0, take);
  }

  /**
   * Liste admin des clients (particuliers) + stats globales.
   * Actif / inactif : champ `particuliers.statut` (ACTIF / INACTIF).
   */
  @Get("clients")
  async getClients(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
    @Query("search") search?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 10), 1), 1000);
    const skip = Math.max(Number(offset ?? 0), 0);
    const q = search?.trim();

    const searchFilter = q
      ? {
          OR: [
            { nom: { contains: q, mode: "insensitive" as const } },
            { prenom: { contains: q, mode: "insensitive" as const } },
            { user: { email: { contains: q, mode: "insensitive" as const } } },
          ],
        }
      : {};

    try {
      const [globalTotal, actifsCount, inactifsCount, filteredTotal, rows] =
        await Promise.all([
          this.prisma.particulier.count(),
          this.prisma.particulier.count({
            where: { statut: ParticulierStatut.ACTIF },
          }),
          this.prisma.particulier.count({
            where: { statut: ParticulierStatut.INACTIF },
          }),
          this.prisma.particulier.count({ where: searchFilter }),
          this.prisma.particulier.findMany({
            where: searchFilter,
            take,
            skip,
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              nom: true,
              prenom: true,
              telephone: true,
              adresse: true,
              avatarUrl: true,
              statut: true,
              points: true,
              createdAt: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  emailVerified: true,
                  codeParrainage: true,
                },
              },
            },
          }),
        ]);

      const demandesCeMoisById = await this.countDemandesParticuliersCeMois(
        rows.map((p) => p.id),
      );

      return {
        stats: {
          total: globalTotal,
          actifs: actifsCount,
          inactifs: inactifsCount,
        },
        total: filteredTotal,
        items: rows.map((p) => {
          const actif = p.statut === ParticulierStatut.ACTIF;
          return {
            id: p.id,
            userId: p.user.id,
            prenom: p.prenom,
            nom: p.nom,
            nomComplet: `${p.prenom} ${p.nom}`.trim(),
            email: p.user.email,
            telephone: p.telephone ?? "",
            adresse: p.adresse ?? "",
            avatarUrl: p.avatarUrl,
            dateAdhesion: p.createdAt.toISOString(),
            points: p.points ?? 0,
            codeParrainage: p.user.codeParrainage ?? "",
            demandesCeMois: demandesCeMoisById.get(p.id) ?? 0,
            // Pas d’abonnement particulier en base pour l’instant.
            abonnementActif: false,
            actif,
            statut: actif ? "Actif" : "Inactif",
          };
        }),
      };
    } catch (err) {
      if (!isParticulierStatutMissingError(err)) throw err;
      this.logger.warn(
        "Liste clients : colonne particuliers.statut absente — repli sur email vérifié. Exécutez: npx prisma migrate deploy",
      );
      const [globalTotal, actifsCount, inactifsCount, filteredTotal, rows] =
        await Promise.all([
          this.prisma.particulier.count(),
          this.prisma.particulier.count({
            where: { user: { emailVerified: true } },
          }),
          this.prisma.particulier.count({
            where: { user: { emailVerified: false } },
          }),
          this.prisma.particulier.count({ where: searchFilter }),
          this.prisma.particulier.findMany({
            where: searchFilter,
            take,
            skip,
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              nom: true,
              prenom: true,
              telephone: true,
              adresse: true,
              avatarUrl: true,
              points: true,
              createdAt: true,
              user: {
                select: {
                  id: true,
                  email: true,
                  emailVerified: true,
                  codeParrainage: true,
                },
              },
            },
          }),
        ]);

      const demandesCeMoisById = await this.countDemandesParticuliersCeMois(
        rows.map((p) => p.id),
      );

      return {
        stats: {
          total: globalTotal,
          actifs: actifsCount,
          inactifs: inactifsCount,
        },
        total: filteredTotal,
        items: rows.map((p) => {
          const actif = p.user.emailVerified;
          return {
            id: p.id,
            userId: p.user.id,
            prenom: p.prenom,
            nom: p.nom,
            nomComplet: `${p.prenom} ${p.nom}`.trim(),
            email: p.user.email,
            telephone: p.telephone ?? "",
            adresse: p.adresse ?? "",
            avatarUrl: p.avatarUrl,
            dateAdhesion: p.createdAt.toISOString(),
            points: p.points ?? 0,
            codeParrainage: p.user.codeParrainage ?? "",
            demandesCeMois: demandesCeMoisById.get(p.id) ?? 0,
            abonnementActif: false,
            actif,
            statut: actif ? "Actif" : "Inactif",
          };
        }),
      };
    }
  }

  private async countDemandesParticuliersCeMois(ids: string[]) {
    const map = new Map<string, number>();
    if (!ids.length) return map;
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const grouped = await this.prisma.prestation.groupBy({
      by: ["particulierId"],
      where: {
        particulierId: { in: ids },
        createdAt: { gte: monthStart },
        statut: { not: StatutPrestation.ANNULEE },
      },
      _count: { _all: true },
    });
    for (const row of grouped) {
      map.set(row.particulierId, row._count._all);
    }
    return map;
  }

  @Get("clients/:id")
  async getClientDetails(@Param("id") particulierId: string) {
    let p: {
      id: string;
      nom: string;
      prenom: string;
      telephone: string | null;
      adresse: string | null;
      avatarUrl: string | null;
      points: number;
      statut?: ParticulierStatut;
      createdAt: Date;
      updatedAt: Date;
      user: {
        id: string;
        email: string;
        emailVerified: boolean;
        codeParrainage: string | null;
        createdAt: Date;
      };
    } | null;

    try {
      p = await this.prisma.particulier.findUnique({
        where: { id: particulierId },
        select: {
          id: true,
          nom: true,
          prenom: true,
          telephone: true,
          adresse: true,
          avatarUrl: true,
          points: true,
          statut: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              email: true,
              emailVerified: true,
              codeParrainage: true,
              createdAt: true,
            },
          },
        },
      });
    } catch (err) {
      if (!isParticulierStatutMissingError(err)) throw err;
      this.logger.warn(
        "Détail client : colonne particuliers.statut absente — repli sur email vérifié. Exécutez: npx prisma migrate deploy",
      );
      p = await this.prisma.particulier.findUnique({
        where: { id: particulierId },
        select: {
          id: true,
          nom: true,
          prenom: true,
          telephone: true,
          adresse: true,
          avatarUrl: true,
          points: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              email: true,
              emailVerified: true,
              codeParrainage: true,
              createdAt: true,
            },
          },
        },
      });
    }

    if (!p) {
      throw new BadRequestException("Client introuvable");
    }

    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);

    const [
      prestationsTotal,
      prestationsAnnulees,
      prestationsTerminees,
      demandesCeMois,
      demandes,
    ] = await Promise.all([
      this.prisma.prestation.count({ where: { particulierId } }),
      this.prisma.prestation.count({
        where: { particulierId, statut: StatutPrestation.ANNULEE },
      }),
      this.prisma.prestation.count({
        where: {
          particulierId,
          statut: {
            in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE],
          },
        },
      }),
      this.prisma.prestation.count({
        where: {
          particulierId,
          createdAt: { gte: monthStart },
          statut: { not: StatutPrestation.ANNULEE },
        },
      }),
      this.prisma.prestation.findMany({
        where: { particulierId },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          typeDeTache: true,
          description: true,
          budget: true,
          ville: true,
          statut: true,
          createdAt: true,
          updatedAt: true,
          prestataire: { select: { nom: true } },
          prestataireService: {
            select: { service: { select: { libelle: true } } },
          },
        },
      }),
    ]);

    const actif =
      p.statut !== undefined
        ? p.statut === ParticulierStatut.ACTIF
        : p.user.emailVerified;

    const demandesMapped = demandes.map((d) => ({
      id: d.id,
      titre:
        d.typeDeTache?.trim() ||
        d.prestataireService?.service?.libelle ||
        "Demande",
      prestataire: d.prestataire?.nom ?? "—",
      service: d.prestataireService?.service?.libelle ?? "—",
      ville: d.ville ?? "",
      budget: d.budget != null ? Math.round(Number(d.budget)) : null,
      statut: statutPrestationLabelFr(d.statut),
      statutCode: d.statut,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    }));

    const historique = [
      {
        at: p.createdAt.toISOString(),
        label: "Compte particulier créé",
        type: "compte",
      },
      ...demandesMapped.slice(0, 40).map((d) => ({
        at: d.createdAt,
        label: `Demande « ${d.titre} » · ${d.statut}`,
        type: "demande",
      })),
    ].sort((a, b) => +new Date(b.at) - +new Date(a.at));

    return {
      id: p.id,
      userId: p.user.id,
      prenom: p.prenom,
      nom: p.nom,
      nomComplet: `${p.prenom} ${p.nom}`.trim(),
      email: p.user.email,
      telephone: p.telephone ?? "",
      adresse: p.adresse ?? "",
      avatarUrl: p.avatarUrl,
      dateAdhesion: p.createdAt.toISOString(),
      compteCreeLe: p.user.createdAt.toISOString(),
      misAJourLe: p.updatedAt.toISOString(),
      points: p.points ?? 0,
      codeParrainage: p.user.codeParrainage ?? "",
      demandesCeMois,
      abonnementActif: false,
      prestationsTotal,
      prestationsAnnulees,
      prestationsTerminees,
      demandes: demandesMapped,
      historique,
      stats: {
        demandes: prestationsTotal,
        terminees: prestationsTerminees,
        annulees: prestationsAnnulees,
        demandesCeMois,
      },
      actif,
      statut: actif ? "Actif" : "Inactif",
    };
  }

  @Patch("clients/:id")
  async updateClient(
    @Param("id") particulierId: string,
    @Body()
    body: {
      prenom?: string;
      nom?: string;
      telephone?: string;
      adresse?: string;
    },
  ) {
    const existing = await this.prisma.particulier.findUnique({
      where: { id: particulierId },
      select: { id: true },
    });
    if (!existing) throw new BadRequestException("Client introuvable");

    const data: Prisma.ParticulierUpdateInput = {};
    if (body.prenom != null) data.prenom = body.prenom.trim();
    if (body.nom != null) data.nom = body.nom.trim();
    if (body.telephone != null) data.telephone = body.telephone.trim() || null;
    if (body.adresse != null) data.adresse = body.adresse.trim() || null;
    if (!Object.keys(data).length) {
      throw new BadRequestException("Aucune modification");
    }
    await this.prisma.particulier.update({
      where: { id: particulierId },
      data,
    });
    return this.getClientDetails(particulierId);
  }

  /**
   * Active / désactive le compte client (`particuliers.statut`).
   */
  @Patch("clients/:id/statut")
  async setClientActif(
    @Param("id") particulierId: string,
    @Body() body: { actif?: boolean },
  ) {
    const actif = Boolean(body?.actif);
    const p = await this.prisma.particulier.findUnique({
      where: { id: particulierId },
      select: { id: true, userId: true },
    });
    if (!p) {
      throw new BadRequestException("Client introuvable");
    }
    try {
      await this.prisma.particulier.update({
        where: { id: p.id },
        data: {
          statut: actif ? ParticulierStatut.ACTIF : ParticulierStatut.INACTIF,
        },
      });
    } catch (err) {
      if (!isParticulierStatutMissingError(err)) throw err;
      this.logger.warn(
        "Mise à jour statut client : colonne particuliers.statut absente — repli sur users.email_verified. Exécutez: npx prisma migrate deploy",
      );
      await this.prisma.user.update({
        where: { id: p.userId },
        data: { emailVerified: actif },
      });
    }
    return this.getClientDetails(particulierId);
  }

  @Delete("clients/:id")
  async deleteClient(@Param("id") particulierId: string) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { id: particulierId },
      select: {
        userId: true,
        user: { select: { role: true } },
      },
    });
    if (!particulier) {
      throw new BadRequestException("Client introuvable");
    }
    if (particulier.user.role !== Role.PARTICULIER) {
      throw new BadRequestException("Utilisateur invalide");
    }
    await this.prisma.user.delete({ where: { id: particulier.userId } });
    return { success: true };
  }

  /**
   * Vue admin prestataires:
   * - compteurs total / actifs / inactifs
   * - liste prestataires (email, tel, métier principal, statut)
   */
  /** Création d’un prestataire depuis le back-office. */
  @Post("prestataires")
  async createPrestataireFromAdmin(@Body() dto: RegisterDto) {
    const payload: RegisterDto = { ...dto, role: "PRESTATAIRE" };
    const result = await this.auth.register(payload);
    /** Pas de token renvoyé à l’admin : il n’est pas connecté en tant que ce prestataire. */
    const prestataireProfile = (
      result.user as { prestataire?: { id?: string; nom?: string } | null }
    ).prestataire;
    return {
      id: result.user.id,
      email: result.user.email,
      role: result.user.role,
      prestataireId: prestataireProfile?.id,
      nom: prestataireProfile?.nom,
    };
  }

  @Get("prestataires")
  async getPrestataires(@Query("limit") limit?: string) {
    const take = Math.min(Math.max(Number(limit ?? 200), 1), 1000);

    const [totalPrestataires, actifsCount, inactifsCount, rows] =
      await Promise.all([
        this.prisma.prestataire.count(),
        this.prisma.prestataire.count({ where: { actif: true } }),
        this.prisma.prestataire.count({ where: { actif: false } }),
        this.prisma.prestataire.findMany({
          take,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            userId: true,
            nom: true,
            telephone: true,
            avatarUrl: true,
            actif: true,
            statutVerification: true,
            points: true,
            user: {
              select: { email: true, codeParrainage: true },
            },
            avis: {
              select: { note: true },
            },
            documents: {
              select: { id: true, statut: true },
            },
            servicesProposes: {
              where: { actif: true },
              orderBy: { createdAt: "asc" },
              select: {
                service: {
                  select: { id: true, libelle: true },
                },
              },
            },
          },
        }),
      ]);

    return {
      stats: {
        total: totalPrestataires,
        actifs: actifsCount,
        inactifs: inactifsCount,
      },
      items: rows.map((p) => {
        const notes = p.avis.map((a) => a.note);
        const noteMoyenne =
          notes.length > 0
            ? Math.round(
                (notes.reduce((sum, n) => sum + n, 0) / notes.length) * 10,
              ) / 10
            : 0;
        const documentsTotal = p.documents.length;
        const documentsValides = p.documents.filter(
          (d) => d.statut === StatutDocument.VALIDE,
        ).length;

        return {
          id: p.id,
          userId: p.userId,
          nom: collapseDuplicateNameTokens(p.nom),
          email: p.user?.email ?? "",
          telephone: p.telephone ?? "",
          avatarUrl: p.avatarUrl,
          metier: p.servicesProposes[0]?.service?.libelle ?? "—",
          serviceIds: p.servicesProposes.map((ps) => ps.service.id),
          statut: p.actif ? "Actif" : "Inactif",
          actif: p.actif,
          statutVerification: p.statutVerification,
          points: p.points ?? 0,
          codeParrainage: p.user?.codeParrainage ?? "",
          noteMoyenne,
          nbAvis: notes.length,
          documentsTotal,
          documentsValides,
        };
      }),
    };
  }

  /**
   * Active ou désactive un prestataire.
   * L’activation n’est autorisée que si statutVerification = VERIFIE.
   */
  @Patch("prestataires/:id/actif")
  async setPrestataireActif(
    @Param("id") prestataireId: string,
    @Body() body: { actif?: boolean },
  ) {
    const actif = Boolean(body?.actif);
    const existing = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: { id: true, userId: true, statutVerification: true },
    });
    if (!existing) {
      throw new BadRequestException("Prestataire introuvable");
    }
    if (
      actif &&
      existing.statutVerification !== StatutVerificationPrestataire.VERIFIE
    ) {
      throw new BadRequestException(
        "Un prestataire ne peut être activé que lorsque son statut de vérification est « Vérifié ».",
      );
    }

    const updated = await this.prisma.prestataire.update({
      where: { id: prestataireId },
      data: { actif },
      select: { id: true, actif: true },
    });

    if (actif) {
      await this.abonnements.grantEssaiGratuit(existing.userId);
    }

    return { id: updated.id, actif: updated.actif };
  }

  @Delete("prestataires/:id")
  async deletePrestataire(@Param("id") prestataireId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: {
        userId: true,
        nom: true,
        user: { select: { role: true, email: true } },
      },
    });
    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }
    if (prestataire.user.role !== Role.PRESTATAIRE) {
      throw new BadRequestException("Utilisateur invalide");
    }
    const nom = prestataire.nom?.trim() || prestataire.user.email;
    await this.prisma.user.delete({ where: { id: prestataire.userId } });
    return { success: true, nom };
  }

  /**
   * Paiements des particuliers vers ce prestataire uniquement
   * (écritures PRESTATION sur le wallet prestataire, liées à une prestation).
   */
  @Get("prestataires/:id/transactions")
  async getPrestatairePaiementsParticuliers(
    @Param("id") prestataireId: string,
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 50), 1), 200);
    const skip = Math.max(Number(offset ?? 0), 0);

    const exists = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: { id: true },
    });
    if (!exists) {
      throw new BadRequestException("Prestataire introuvable");
    }

    const prestWallet = await this.prisma.wallet.findUnique({
      where: { prestataireId },
      select: { id: true },
    });
    if (!prestWallet) {
      return { total: 0, items: [] };
    }

    const where = {
      walletId: prestWallet.id,
      type: TransactionType.PRESTATION,
    };

    const [total, rows] = await Promise.all([
      this.prisma.walletTransaction.count({ where }),
      this.prisma.walletTransaction.findMany({
        where,
        take,
        skip,
        orderBy: { createdAt: "desc" },
        include: {
          prestation: {
            select: {
              id: true,
              budget: true,
              particulier: { select: { prenom: true, nom: true } },
              prestataireService: {
                select: { service: { select: { libelle: true } } },
              },
            },
          },
        },
      }),
    ]);

    const items = rows.map((row) => {
      const meta = row.meta as
        | { gross?: number; fee?: number; net?: number }
        | null
        | undefined;
      const grossFromMeta =
        meta && typeof meta.gross === "number" && !Number.isNaN(meta.gross)
          ? meta.gross
          : null;
      const budget = row.prestation?.budget;
      const grossFromBudget = budget != null ? Number(budget) : null;
      const montantPayeParClient =
        grossFromMeta ??
        (grossFromBudget != null && !Number.isNaN(grossFromBudget)
          ? grossFromBudget
          : Number(row.amount));

      const particulier = row.prestation?.particulier;
      const clientNom = particulier
        ? `${particulier.prenom} ${particulier.nom}`.trim()
        : "—";

      const serviceLibelle =
        row.prestation?.prestataireService?.service?.libelle ?? "—";

      return {
        id: row.id,
        date: row.createdAt.toISOString(),
        montant: montantPayeParClient,
        montantNetPrestataire: Number(row.amount),
        clientNom,
        serviceLibelle,
        prestationId: row.prestationId,
        statut: "Payé",
      };
    });

    return { total, items };
  }

  @Get("prestataires/:id")
  async getPrestataireDetails(@Param("id") prestataireId: string) {
    /** Toujours solde seul sur le include : évite l’erreur Prisma si `balance_plafond` / `statut_prestataire_wallet` ne sont pas encore migrés. */
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: prestataireAdminDetailSelect(),
    });

    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }

    let walletStatutPrestataire: PrestataireWalletStatut =
      PrestataireWalletStatut.ACTIF;
    let walletBalancePlafond: number | null = null;
    try {
      const wExtra = await this.prisma.wallet.findUnique({
        where: { prestataireId },
        select: { balancePlafond: true, statutPrestataire: true },
      });
      if (wExtra) {
        if (wExtra.statutPrestataire != null) {
          walletStatutPrestataire = wExtra.statutPrestataire;
        }
        if (wExtra.balancePlafond != null) {
          walletBalancePlafond = Number(wExtra.balancePlafond);
        }
      }
    } catch (err) {
      this.logger.debug(
        `Wallet plafond/statut non disponibles en base (migrate ?) — ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const notes = prestataire.avis.map((a) => a.note);
    const noteMoyenne =
      notes.length > 0
        ? Math.round(
            (notes.reduce((sum, n) => sum + n, 0) / notes.length) * 10,
          ) / 10
        : 0;
    const libelles = prestataire.servicesProposes.map((s) => s.service.libelle);
    const metier =
      libelles.length === 0
        ? "—"
        : libelles.length === 1
          ? libelles[0]
          : libelles.join(", ");

    const latestAbonnement = await this.prisma.abonnement.findFirst({
      where: { prestataireId },
      orderBy: { createdAt: "desc" },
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

    const abonnementCourant = latestAbonnement
      ? {
          id: latestAbonnement.id,
          offreId: latestAbonnement.offreId,
          offreLibelle: latestAbonnement.offre.libelle,
          offrePrix: Number(latestAbonnement.offre.prix),
          dureeMois: latestAbonnement.offre.dureeMois,
          dateDebut: latestAbonnement.dateDebut.toISOString().slice(0, 10),
          dateFin: latestAbonnement.dateFin.toISOString().slice(0, 10),
          statutAffichage: this.abonnements.resolveStatutAffichage(
            latestAbonnement,
          ),
        }
      : null;

    return {
      id: prestataire.id,
      nom: collapseDuplicateNameTokens(prestataire.nom),
      email: prestataire.user?.email ?? "",
      telephone: prestataire.telephone ?? "",
      adresse: prestataire.adresse ?? "",
      bio: prestataire.bio ?? "",
      avatarUrl: prestataire.avatarUrl,
      actif: prestataire.actif,
      statutVerification: prestataire.statutVerification,
      dateAdhesion: prestataire.createdAt.toISOString(),
      points: prestataire.points ?? 0,
      codeParrainage: prestataire.user?.codeParrainage ?? "",
      metier,
      noteMoyenne,
      nbAvis: notes.length,
      walletBalance: prestataire.wallet
        ? Number(prestataire.wallet.balance)
        : 0,
      walletStatutPrestataire,
      walletBalancePlafond,
      services: prestataire.servicesProposes.map((s) => ({
        id: s.id,
        libelle: s.service.libelle,
      })),
      documents: prestataire.documents.map((d) => ({
        id: d.id,
        typeCode: d.typeDocument.code,
        typeLibelle: d.typeDocument.libelle,
        obligatoire: d.typeDocument.obligatoire,
        statut: d.statut,
        motifRefus: d.motifRefus,
        fichierUrl: d.fichierUrl,
        nomFichier: d.nomFichier,
        updatedAt: d.updatedAt,
      })),
      abonnementCourant,
    };
  }

  @Patch("prestataires/:id/wallet/statut")
  async patchPrestataireWalletStatut(
    @Param("id") prestataireId: string,
    @Body() body: { statut?: string },
  ) {
    const s = body.statut;
    if (s !== "ACTIF" && s !== "BLOQUE") {
      throw new BadRequestException("statut doit être ACTIF ou BLOQUE");
    }
    const exists = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: { id: true },
    });
    if (!exists) {
      throw new BadRequestException("Prestataire introuvable");
    }
    let wallet = await this.prisma.wallet.findUnique({
      where: { prestataireId },
    });
    if (!wallet) {
      wallet = await this.prisma.wallet.create({
        data: {
          type: WalletType.PRESTATAIRE,
          prestataireId,
          statutPrestataire: s as PrestataireWalletStatut,
        },
      });
    } else {
      wallet = await this.prisma.wallet.update({
        where: { id: wallet.id },
        data: { statutPrestataire: s as PrestataireWalletStatut },
      });
    }
    return { statutPrestataire: wallet.statutPrestataire };
  }

  @Patch("prestataires/:id/wallet/plafond")
  async patchPrestataireWalletPlafond(
    @Param("id") prestataireId: string,
    @Body() body: { montantMax?: number | null },
  ) {
    if (!("montantMax" in body)) {
      throw new BadRequestException(
        "montantMax requis (nombre positif ou null pour retirer le plafond)",
      );
    }
    const raw = body.montantMax;
    let balancePlafond: number | null;
    if (raw === null) {
      balancePlafond = null;
    } else {
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0) {
        throw new BadRequestException("montantMax invalide");
      }
      balancePlafond = n;
    }
    const exists = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
      select: { id: true },
    });
    if (!exists) {
      throw new BadRequestException("Prestataire introuvable");
    }
    let wallet = await this.prisma.wallet.findUnique({
      where: { prestataireId },
    });
    if (!wallet) {
      wallet = await this.prisma.wallet.create({
        data: {
          type: WalletType.PRESTATAIRE,
          prestataireId,
          balancePlafond,
        },
      });
    } else {
      if (balancePlafond != null) {
        const bal = Math.round(Number(wallet.balance) * 100) / 100;
        const max = Math.round(balancePlafond * 100) / 100;
        if (bal > max) {
          throw new BadRequestException(
            `Le solde actuel (${bal} FCFA) est déjà supérieur au plafond choisi. Le solde maximal doit être au moins égal au solde actuel.`,
          );
        }
      }
      wallet = await this.prisma.wallet.update({
        where: { id: wallet.id },
        data: { balancePlafond },
      });
    }
    return {
      balancePlafond:
        wallet.balancePlafond != null ? Number(wallet.balancePlafond) : null,
    };
  }

  @Delete("prestataires/:prestataireId/documents/:documentId")
  async deletePrestataireDocument(
    @Param("prestataireId") prestataireId: string,
    @Param("documentId") documentId: string,
  ) {
    const existing = await this.prisma.prestataireDocument.findFirst({
      where: { id: documentId, prestataireId },
      select: { id: true },
    });
    if (!existing) {
      throw new BadRequestException("Document introuvable pour ce prestataire");
    }
    await this.prisma.prestataireDocument.delete({
      where: { id: existing.id },
    });
    return { success: true };
  }

  @Patch("prestataires/:prestataireId/documents/:documentId/validate")
  async validatePrestataireDocument(
    @Param("prestataireId") prestataireId: string,
    @Param("documentId") documentId: string,
    @CurrentUser() admin: CurrentUserPayload,
  ) {
    const existing = await this.prisma.prestataireDocument.findFirst({
      where: { id: documentId, prestataireId },
      select: { id: true, prestataireId: true },
    });

    if (!existing) {
      throw new BadRequestException("Document introuvable pour ce prestataire");
    }

    const now = new Date();
    await this.prisma.prestataireDocument.update({
      where: { id: existing.id },
      data: {
        statut: StatutDocument.VALIDE,
        validePar: admin.userId,
        valideAt: now,
        motifRefus: null,
      },
    });

    const [requiredTypesCount, validatedRequiredDocsCount] = await Promise.all([
      this.prisma.typeDocument.count({
        where: { actif: true, obligatoire: true },
      }),
      this.prisma.prestataireDocument.count({
        where: {
          prestataireId,
          statut: StatutDocument.VALIDE,
          typeDocument: { actif: true, obligatoire: true },
        },
      }),
    ]);

    const nextStatus =
      requiredTypesCount > 0 && validatedRequiredDocsCount >= requiredTypesCount
        ? StatutVerificationPrestataire.VERIFIE
        : StatutVerificationPrestataire.EN_ATTENTE;

    if (nextStatus === StatutVerificationPrestataire.VERIFIE) {
      await this.prestataires.updateStatutVerification(
        prestataireId,
        StatutVerificationPrestataire.VERIFIE,
      );
    } else {
      const prestataire = await this.prisma.prestataire.update({
        where: { id: prestataireId },
        data: { statutVerification: nextStatus },
        select: { id: true, userId: true, telephone: true },
      });
      await this.prestataires.notifyVerificationStatusChange({
        prestataireId: prestataire.id,
        userId: prestataire.userId,
        telephone: prestataire.telephone,
        statut: StatutVerificationPrestataire.EN_ATTENTE,
        documentProgress: true,
      });
    }

    return {
      ok: true,
      documentId: existing.id,
      prestataireId,
      statutVerification: nextStatus,
    };
  }

  @Patch("prestataires/:prestataireId/documents/:documentId/reject")
  async rejectPrestataireDocument(
    @Param("prestataireId") prestataireId: string,
    @Param("documentId") documentId: string,
    @Body() body: { motif?: string },
  ) {
    const motif = (body?.motif ?? "").trim();
    if (motif.length < 3) {
      throw new BadRequestException(
        "Merci d’indiquer un motif de refus (au moins 3 caractères).",
      );
    }

    const existing = await this.prisma.prestataireDocument.findFirst({
      where: { id: documentId, prestataireId },
      select: { id: true },
    });

    if (!existing) {
      throw new BadRequestException("Document introuvable pour ce prestataire");
    }

    await this.prisma.prestataireDocument.update({
      where: { id: existing.id },
      data: {
        statut: StatutDocument.REFUSE,
        motifRefus: motif,
        validePar: null,
        valideAt: null,
      },
    });

    await this.prestataires.updateStatutVerification(
      prestataireId,
      StatutVerificationPrestataire.REFUSE,
      motif,
    );

    return {
      ok: true,
      documentId: existing.id,
      prestataireId,
      statutVerification: StatutVerificationPrestataire.REFUSE,
    };
  }

  /**
   * Demandes Mille Services : KPIs sur les prestations + liste paginée avec statut.
   * Query optionnelle `statut` : filtre sur la liste (valeur enum, ex. EN_ATTENTE).
   */
  @Get("demandes-mille-services")
  async getDemandesMilleServices(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
    @Query("statut") statutFilter?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 20), 1), 1000);
    const skip = Math.max(Number(offset ?? 0), 0);

    const allowed = new Set<string>(Object.values(StatutPrestation));
    const listWhere =
      statutFilter && allowed.has(statutFilter)
        ? { statut: statutFilter as StatutPrestation }
        : {};

    const [
      total,
      enAttente,
      acceptee,
      enCours,
      terminee,
      payee,
      refusee,
      annulee,
      filteredTotal,
      rows,
    ] = await Promise.all([
      this.prisma.prestation.count(),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.EN_ATTENTE },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.ACCEPTEE },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.EN_COURS },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.TERMINEE },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.PAYEE },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.REFUSEE },
      }),
      this.prisma.prestation.count({
        where: { statut: StatutPrestation.ANNULEE },
      }),
      this.prisma.prestation.count({ where: listWhere }),
      this.prisma.prestation.findMany({
        where: listWhere,
        take,
        skip,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          statut: true,
          typeDeTache: true,
          description: true,
          adresse: true,
          createdAt: true,
          updatedAt: true,
          particulier: {
            select: { id: true, nom: true, prenom: true, telephone: true },
          },
          prestataire: { select: { id: true, nom: true, telephone: true } },
          prestataireService: {
            select: {
              service: {
                select: {
                  libelle: true,
                  slug: true,
                  commissionRate: true,
                },
              },
            },
          },
          lignes: {
            select: { prix: true },
          },
        },
      }),
    ]);

    return {
      stats: {
        total,
        enAttente,
        acceptee,
        enCours,
        terminee,
        payee,
        refusee,
        annulee,
      },
      total: filteredTotal,
      items: rows.map((r) => {
        const prixValues = (r.lignes ?? []).map((l) => l.prix);
        const hasAllPrices =
          prixValues.length > 0 &&
          prixValues.every(
            (p) => p != null && Number.isFinite(Number(p)) && Number(p) > 0,
          );
        const prix = hasAllPrices
          ? Math.round(
              prixValues.reduce((sum, p) => sum + Number(p), 0),
            )
          : null;
        const commissionMilleServices =
          prix != null
            ? this.wallets.splitPrestationAmount(prix, {
                serviceCommissionRate:
                  r.prestataireService?.service?.commissionRate ?? null,
              }).fee
            : null;
        return {
          id: r.id,
          statut: r.statut,
          statutLabel: statutPrestationLabelFr(r.statut),
          typeDeTache: r.typeDeTache ?? null,
          description: r.description ?? null,
          prix,
          commissionMilleServices,
          adresse: r.adresse ?? null,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
          serviceLibelle: r.prestataireService?.service?.libelle ?? null,
          particulier: {
            id: r.particulier.id,
            nomComplet: `${r.particulier.prenom} ${r.particulier.nom}`.trim(),
            telephone: r.particulier.telephone ?? null,
          },
          prestataire: {
            id: r.prestataire.id,
            nom: collapseDuplicateNameTokens(r.prestataire.nom),
            telephone: r.prestataire.telephone ?? null,
          },
        };
      }),
    };
  }

  @Get("demandes-mille-services/:id")
  async getDemandeMilleService(@Param("id") id: string) {
    const row = await this.prisma.prestation.findUnique({
      where: { id },
      select: {
        id: true,
        statut: true,
        typeDeTache: true,
        description: true,
        imageUrl: true,
        budget: true,
        adresse: true,
        latitude: true,
        longitude: true,
        codePostal: true,
        ville: true,
        noteParticulier: true,
        acceptedAt: true,
        startedAt: true,
        completedAt: true,
        annulePar: true,
        pointsUtilises: true,
        reductionPointsFcfa: true,
        createdAt: true,
        updatedAt: true,
        particulier: {
          select: {
            id: true,
            nom: true,
            prenom: true,
            telephone: true,
            userId: true,
          },
        },
        prestataire: {
          select: { id: true, nom: true, telephone: true, avatarUrl: true },
        },
        prestataireService: {
          select: {
            id: true,
            service: { select: { id: true, libelle: true, slug: true } },
          },
        },
        lignes: {
          select: {
            id: true,
            libelle: true,
            prix: true,
          },
          orderBy: { createdAt: "asc" },
        },
        avis: {
          select: {
            id: true,
            note: true,
            commentaire: true,
            createdAt: true,
          },
        },
      },
    });
    if (!row) throw new NotFoundException("Prestation introuvable");

    return {
      id: row.id,
      statut: row.statut,
      statutLabel: statutPrestationLabelFr(row.statut),
      typeDeTache: row.typeDeTache ?? null,
      description: row.description ?? null,
      imageUrl: row.imageUrl ?? null,
      budget: row.budget != null ? Number(row.budget) : null,
      adresse: row.adresse ?? null,
      latitude: row.latitude != null ? Number(row.latitude) : null,
      longitude: row.longitude != null ? Number(row.longitude) : null,
      codePostal: row.codePostal ?? null,
      ville: row.ville ?? null,
      noteParticulier: row.noteParticulier ?? null,
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      startedAt: row.startedAt?.toISOString() ?? null,
      completedAt: row.completedAt?.toISOString() ?? null,
      annulePar: row.annulePar ?? null,
      pointsUtilises: row.pointsUtilises,
      reductionPointsFcfa: row.reductionPointsFcfa,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      serviceLibelle: row.prestataireService?.service?.libelle ?? null,
      serviceSlug: row.prestataireService?.service?.slug ?? null,
      particulier: {
        id: row.particulier.id,
        userId: row.particulier.userId,
        nomComplet: `${row.particulier.prenom} ${row.particulier.nom}`.trim(),
        telephone: row.particulier.telephone ?? null,
      },
      prestataire: {
        id: row.prestataire.id,
        nom: collapseDuplicateNameTokens(row.prestataire.nom),
        telephone: row.prestataire.telephone ?? null,
        avatarUrl: row.prestataire.avatarUrl ?? null,
      },
      lignes: row.lignes.map((l) => ({
        id: l.id,
        libelle: l.libelle,
        prix: l.prix != null ? Number(l.prix) : null,
      })),
      avis: row.avis
        ? {
            id: row.avis.id,
            note: row.avis.note,
            commentaire: row.avis.commentaire ?? null,
            createdAt: row.avis.createdAt.toISOString(),
          }
        : null,
    };
  }

  /** Inscriptions testeurs Android (landing page). */
  @Get("testeurs")
  async getTesteurs(
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
    @Query("q") q?: string,
  ) {
    const take = Math.min(Math.max(Number(limit ?? 20), 1), 100);
    const skip = Math.max(Number(offset ?? 0), 0);
    const search = (q ?? "").trim();

    const where: Prisma.BetaTesteurInscriptionWhereInput = search
      ? {
          OR: [
            { nom: { contains: search, mode: "insensitive" } },
            { prenom: { contains: search, mode: "insensitive" } },
            { email: { contains: search, mode: "insensitive" } },
            { telephone: { contains: search, mode: "insensitive" } },
          ],
        }
      : {};

    const [total, rows] = await Promise.all([
      this.prisma.betaTesteurInscription.count({ where }),
      this.prisma.betaTesteurInscription.findMany({
        where,
        take,
        skip,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          nom: true,
          prenom: true,
          email: true,
          telephone: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);

    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        nom: r.nom,
        prenom: r.prenom,
        email: r.email,
        telephone: r.telephone,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  }

  private parseServiceAudience(
    value: unknown,
    { required = false }: { required?: boolean } = {},
  ): ServiceAudience | undefined {
    if (value === undefined || value === null || value === "") {
      if (required) {
        throw new BadRequestException(
          "Audience requise : DOMESTIQUE, PROFESSIONNEL ou LES_DEUX.",
        );
      }
      return undefined;
    }
    const raw = String(value).trim().toUpperCase();
    if (
      raw === ServiceAudience.DOMESTIQUE ||
      raw === ServiceAudience.PROFESSIONNEL ||
      raw === ServiceAudience.LES_DEUX
    ) {
      return raw as ServiceAudience;
    }
    throw new BadRequestException(
      "Audience invalide. Valeurs : DOMESTIQUE, PROFESSIONNEL, LES_DEUX.",
    );
  }

  /** Liste des métiers (services) avec nombre de prestataires liés (ligne PrestataireService). */
  @Get("services")
  async getServicesForAdmin() {
    const settings = await this.commission.getSettings();
    const rows = await this.prisma.service.findMany({
      orderBy: { libelle: "asc" },
      select: {
        id: true,
        libelle: true,
        slug: true,
        icone: true,
        audience: true,
        actif: true,
        commissionRate: true,
        createdAt: true,
        _count: {
          select: { prestataires: true, catalogue: true },
        },
      },
    });
    return {
      defaultCommissionRate: settings.defaultRate,
      items: rows.map((s) => {
        const override =
          s.commissionRate != null ? Number(s.commissionRate) : null;
        return {
          id: s.id,
          libelle: s.libelle,
          slug: s.slug,
          icone: s.icone,
          audience: s.audience,
          actif: s.actif,
          commissionRate: override,
          effectiveCommissionRate: override ?? settings.defaultRate,
          createdAt: s.createdAt.toISOString(),
          prestatairesCount: s._count.prestataires,
          prestationsCount: s._count.catalogue,
        };
      }),
    };
  }

  @Post("services")
  async createService(
    @Body()
    body: {
      libelle?: string;
      icone?: string | null;
      audience?: string;
      prestations?: string[] | string;
    },
  ) {
    const libelle = body?.libelle?.trim();
    if (!libelle) {
      throw new BadRequestException("Libellé requis");
    }
    const icone = this.normalizeServiceIcone(body?.icone);
    const audience =
      this.parseServiceAudience(body?.audience) ?? ServiceAudience.LES_DEUX;
    const base = this.slugifyServiceLabel(libelle);
    const slug = await this.ensureUniqueServiceSlug(base);
    const prestationLibelles = this.normalizeCatalogueLibelles(body?.prestations);

    const created = await this.prisma.$transaction(async (tx) => {
      const service = await tx.service.create({
        data: {
          libelle,
          slug,
          icone,
          audience,
          tarifs: null,
          actif: true,
        },
        select: {
          id: true,
          libelle: true,
          slug: true,
          icone: true,
          audience: true,
          actif: true,
          createdAt: true,
        },
      });

      if (prestationLibelles.length) {
        await tx.cataloguePrestation.createMany({
          data: prestationLibelles.map((label, index) => ({
            serviceId: service.id,
            libelle: label,
            ordre: index + 1,
            actif: true,
          })),
          skipDuplicates: true,
        });
      }

      const counts = await tx.service.findUnique({
        where: { id: service.id },
        select: {
          _count: { select: { prestataires: true, catalogue: true } },
        },
      });

      return {
        ...service,
        prestatairesCount: counts?._count.prestataires ?? 0,
        prestationsCount: counts?._count.catalogue ?? 0,
      };
    });

    void this.retention
      .notifyNewService(created.id, created.libelle)
      .catch((e) =>
        this.logger.warn(
          `rétention new_service: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    return {
      id: created.id,
      libelle: created.libelle,
      slug: created.slug,
      icone: created.icone,
      audience: created.audience,
      actif: created.actif,
      createdAt: created.createdAt.toISOString(),
      prestatairesCount: created.prestatairesCount,
      prestationsCount: created.prestationsCount,
    };
  }

  /** Catalogue de prestations d'un métier (sans prix). */
  @Get("services/:serviceId/prestations")
  async getServiceCatalogue(@Param("serviceId") serviceId: string) {
    const service = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { id: true, libelle: true },
    });
    if (!service) {
      throw new BadRequestException("Métier introuvable");
    }
    const rows = await this.prisma.cataloguePrestation.findMany({
      where: { serviceId },
      orderBy: [{ ordre: "asc" }, { libelle: "asc" }],
      select: {
        id: true,
        libelle: true,
        ordre: true,
        actif: true,
        createdAt: true,
        _count: { select: { offres: true } },
      },
    });
    return {
      service: { id: service.id, libelle: service.libelle },
      items: rows.map((r) => ({
        id: r.id,
        libelle: r.libelle,
        ordre: r.ordre,
        actif: r.actif,
        createdAt: r.createdAt.toISOString(),
        offresCount: r._count.offres,
      })),
    };
  }

  /**
   * Ajoute en une fois toutes les prestations du catalogue d'un métier.
   * Une ligne = un libellé. Les doublons (même libellé) sont ignorés.
   */
  @Post("services/:serviceId/prestations/bulk")
  async bulkCreateServiceCatalogue(
    @Param("serviceId") serviceId: string,
    @Body() body: { libelles?: string[] | string; prestations?: string[] | string },
  ) {
    const service = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { id: true, libelle: true },
    });
    if (!service) {
      throw new BadRequestException("Métier introuvable");
    }

    const libelles = this.normalizeCatalogueLibelles(
      body?.libelles ?? body?.prestations,
    );
    if (!libelles.length) {
      throw new BadRequestException("Au moins une prestation est requise");
    }
    if (libelles.length > 200) {
      throw new BadRequestException("Maximum 200 prestations par envoi");
    }

    const existing = await this.prisma.cataloguePrestation.findMany({
      where: { serviceId },
      select: { libelle: true, ordre: true },
    });
    const existingKeys = new Set(
      existing.map((e) => e.libelle.trim().toLowerCase()),
    );
    const maxOrdre = existing.reduce((m, e) => Math.max(m, e.ordre ?? 0), 0);
    const toCreate = libelles.filter((l) => !existingKeys.has(l.toLowerCase()));

    if (toCreate.length) {
      await this.prisma.cataloguePrestation.createMany({
        data: toCreate.map((label, index) => ({
          serviceId,
          libelle: label,
          ordre: maxOrdre + index + 1,
          actif: true,
        })),
        skipDuplicates: true,
      });
    }

    const rows = await this.prisma.cataloguePrestation.findMany({
      where: { serviceId },
      orderBy: [{ ordre: "asc" }, { libelle: "asc" }],
      select: {
        id: true,
        libelle: true,
        ordre: true,
        actif: true,
        createdAt: true,
        _count: { select: { offres: true } },
      },
    });

    return {
      service: { id: service.id, libelle: service.libelle },
      created: toCreate.length,
      skipped: libelles.length - toCreate.length,
      items: rows.map((r) => ({
        id: r.id,
        libelle: r.libelle,
        ordre: r.ordre,
        actif: r.actif,
        createdAt: r.createdAt.toISOString(),
        offresCount: r._count.offres,
      })),
    };
  }

  @Patch("services/:serviceId/prestations/:prestationId")
  async updateServiceCatalogueItem(
    @Param("serviceId") serviceId: string,
    @Param("prestationId") prestationId: string,
    @Body() body: { libelle?: string; actif?: boolean; ordre?: number },
  ) {
    const existing = await this.prisma.cataloguePrestation.findFirst({
      where: { id: prestationId, serviceId },
      select: { id: true },
    });
    if (!existing) {
      throw new BadRequestException("Prestation introuvable");
    }
    const data: { libelle?: string; actif?: boolean; ordre?: number } = {};
    if (body.libelle !== undefined) {
      const libelle = body.libelle.trim();
      if (!libelle) throw new BadRequestException("Libellé invalide");
      if (libelle.length > 200) {
        throw new BadRequestException("Libellé trop long");
      }
      data.libelle = libelle;
    }
    if (typeof body.actif === "boolean") data.actif = body.actif;
    if (body.ordre !== undefined) {
      const ordre = Number(body.ordre);
      if (!Number.isInteger(ordre) || ordre < 0) {
        throw new BadRequestException("Ordre invalide");
      }
      data.ordre = ordre;
    }
    if (!Object.keys(data).length) {
      throw new BadRequestException("Aucune modification");
    }
    try {
      const updated = await this.prisma.cataloguePrestation.update({
        where: { id: prestationId },
        data,
        select: {
          id: true,
          libelle: true,
          ordre: true,
          actif: true,
          createdAt: true,
          _count: { select: { offres: true } },
        },
      });
      return {
        id: updated.id,
        libelle: updated.libelle,
        ordre: updated.ordre,
        actif: updated.actif,
        createdAt: updated.createdAt.toISOString(),
        offresCount: updated._count.offres,
      };
    } catch {
      throw new BadRequestException(
        "Impossible de mettre à jour (libellé déjà présent ?)",
      );
    }
  }

  @Delete("services/:serviceId/prestations/:prestationId")
  async deleteServiceCatalogueItem(
    @Param("serviceId") serviceId: string,
    @Param("prestationId") prestationId: string,
  ) {
    const existing = await this.prisma.cataloguePrestation.findFirst({
      where: { id: prestationId, serviceId },
      select: { id: true },
    });
    if (!existing) {
      throw new BadRequestException("Prestation introuvable");
    }
    await this.prisma.cataloguePrestation.delete({ where: { id: prestationId } });
    return { ok: true, id: prestationId };
  }

  private normalizeCatalogueLibelles(raw: unknown): string[] {
    const lines: string[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (typeof item === "string") lines.push(item);
        else if (item && typeof item === "object" && "libelle" in item) {
          const libelle = (item as { libelle?: unknown }).libelle;
          if (typeof libelle === "string") lines.push(libelle);
        }
      }
    } else if (typeof raw === "string") {
      lines.push(...raw.split(/\r?\n|;/));
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const line of lines) {
      const label = line.replace(/^\s*[-•*\d.)]+\s*/, "").trim();
      if (!label) continue;
      if (label.length > 200) {
        throw new BadRequestException(
          `Libellé trop long (max 200) : « ${label.slice(0, 40)}… »`,
        );
      }
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(label);
    }
    return out;
  }

  @Patch("services/:serviceId")
  async updateService(
    @Param("serviceId") serviceId: string,
    @Body()
    body: {
      actif?: boolean;
      libelle?: string;
      icone?: string | null;
      audience?: string;
      /** Fraction 0–1, pourcentage 0–100, ou null pour revenir au taux global. */
      commissionRate?: number | string | null;
    },
  ) {
    const existing = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { id: true },
    });
    if (!existing) {
      throw new BadRequestException("Métier introuvable");
    }
    if (body.actif === false) {
      const rattaches = await this.prisma.prestataireService.count({
        where: { serviceId },
      });
      if (rattaches > 0) {
        throw new BadRequestException(
          `Impossible de désactiver ce service : ${rattaches} prestataire(s) encore rattaché(s). Retirez les rattachements avant.`,
        );
      }
    }
    const data: {
      actif?: boolean;
      libelle?: string;
      slug?: string;
      icone?: string | null;
      audience?: ServiceAudience;
      commissionRate?: Prisma.Decimal | null;
    } = {};
    if (typeof body.actif === "boolean") {
      data.actif = body.actif;
    }
    if (body.libelle !== undefined) {
      const libelle = body.libelle.trim();
      if (!libelle) {
        throw new BadRequestException("Libellé invalide");
      }
      data.libelle = libelle;
      const base = this.slugifyServiceLabel(libelle);
      data.slug = await this.ensureUniqueServiceSlug(base, serviceId);
    }
    if (body.icone !== undefined) {
      data.icone = this.normalizeServiceIcone(body.icone);
    }
    if (body.audience !== undefined) {
      data.audience = this.parseServiceAudience(body.audience, {
        required: true,
      });
    }
    if (body.commissionRate !== undefined) {
      if (body.commissionRate === null || body.commissionRate === "") {
        data.commissionRate = null;
      } else {
        data.commissionRate = new Prisma.Decimal(
          this.commission.normalizeIncomingRate(body.commissionRate),
        );
      }
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("Aucune modification");
    }
    const updated = await this.prisma.service.update({
      where: { id: serviceId },
      data,
      select: {
        id: true,
        libelle: true,
        slug: true,
        icone: true,
        audience: true,
        actif: true,
        commissionRate: true,
        createdAt: true,
        _count: { select: { prestataires: true, catalogue: true } },
      },
    });
    if (body.commissionRate !== undefined) {
      this.commission.invalidateCaches();
    }
    return {
      id: updated.id,
      libelle: updated.libelle,
      slug: updated.slug,
      icone: updated.icone,
      audience: updated.audience,
      actif: updated.actif,
      commissionRate:
        updated.commissionRate != null
          ? Number(updated.commissionRate)
          : null,
      createdAt: updated.createdAt.toISOString(),
      prestatairesCount: updated._count.prestataires,
      prestationsCount: updated._count.catalogue,
    };
  }

  private normalizeServiceIcone(value: unknown): string | null {
    if (value == null) return null;
    const s = String(value).trim();
    if (!s) return null;
    if (s.length > 2000) {
      throw new BadRequestException("URL d'icône trop longue");
    }
    if (!/^https?:\/\//i.test(s)) {
      throw new BadRequestException("L'icône doit être une adresse https");
    }
    return s;
  }

  private slugifyServiceLabel(input: string): string {
    const s = input
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return s || "service";
  }

  private async ensureUniqueServiceSlug(
    base: string,
    excludeServiceId?: string,
  ): Promise<string> {
    let slug = base;
    let n = 0;
    while (true) {
      const row = await this.prisma.service.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!row || row.id === excludeServiceId) {
        return slug;
      }
      n += 1;
      slug = `${base}-${n}`;
    }
  }

  /** Prestataires inscrits sur un métier (service). */
  @Get("services/:serviceId/prestataires")
  async getPrestatairesByService(@Param("serviceId") serviceId: string) {
    const service = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { id: true, libelle: true },
    });
    if (!service) {
      throw new BadRequestException("Métier (service) introuvable");
    }

    const links = await this.prisma.prestataireService.findMany({
      where: { serviceId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        actif: true,
        prestataire: {
          select: {
            id: true,
            nom: true,
            telephone: true,
            actif: true,
            statutVerification: true,
            user: { select: { email: true } },
          },
        },
      },
    });

    return {
      service: { id: service.id, libelle: service.libelle },
      items: links.map((l) => ({
        id: l.prestataire.id,
        nom: collapseDuplicateNameTokens(l.prestataire.nom),
        email: l.prestataire.user?.email ?? "",
        telephone: l.prestataire.telephone ?? "",
        actif: l.prestataire.actif,
        offreActive: l.actif,
        statutVerification: l.prestataire.statutVerification,
      })),
    };
  }

  /** Supprime un métier uniquement si aucun prestataire n’y est rattaché. */
  @Delete("services/:serviceId")
  async deleteService(@Param("serviceId") serviceId: string) {
    const count = await this.prisma.prestataireService.count({
      where: { serviceId },
    });
    if (count > 0) {
      throw new BadRequestException(
        "Impossible de supprimer : des prestataires sont encore inscrits à ce métier.",
      );
    }
    await this.prisma.service.delete({ where: { id: serviceId } });
    return { ok: true, id: serviceId };
  }

  /** Liste des offres d'abonnement (admin). */
  @Get("offres")
  async getOffresForAdmin() {
    const rows = await this.prisma.offre.findMany({
      orderBy: [{ ordre: "asc" }, { createdAt: "desc" }],
      select: {
        id: true,
        code: true,
        libelle: true,
        description: true,
        prix: true,
        dureeMois: true,
        actif: true,
        ordre: true,
        createdAt: true,
      },
    });
    return {
      items: rows.map((o) => ({
        id: o.id,
        code: o.code,
        libelle: o.libelle,
        description: o.description ?? "",
        prix: Number(o.prix),
        dureeMois: o.dureeMois,
        actif: o.actif,
        ordre: o.ordre,
        createdAt: o.createdAt.toISOString(),
      })),
    };
  }

  /** Crée une offre d'abonnement (admin). */
  @Post("offres")
  async createOffre(
    @Body()
    body: {
      code?: string;
      libelle?: string;
      description?: string;
      prix?: number;
      dureeMois?: number;
      ordre?: number;
    },
  ) {
    const libelle = (body?.libelle ?? "").trim();
    if (!libelle) throw new BadRequestException("Libellé requis");

    const prix = Number(body?.prix);
    if (!Number.isFinite(prix) || prix < 0) {
      throw new BadRequestException("Prix invalide");
    }

    const dureeMois = Number(body?.dureeMois);
    if (!Number.isInteger(dureeMois) || dureeMois <= 0) {
      throw new BadRequestException("Durée (mois) invalide");
    }

    const ordreRaw = body?.ordre;
    const ordre =
      ordreRaw == null
        ? 0
        : Number.isFinite(Number(ordreRaw))
          ? Number(ordreRaw)
          : 0;

    const rawCode = (body?.code ?? "").trim();
    const baseCode = rawCode || this.slugifyServiceLabel(libelle);
    const code = await this.ensureUniqueOffreCode(baseCode);

    const created = await this.prisma.offre.create({
      data: {
        code,
        libelle,
        description: body?.description?.trim() || null,
        prix,
        dureeMois,
        ordre,
        actif: true,
      },
      select: {
        id: true,
        code: true,
        libelle: true,
        description: true,
        prix: true,
        dureeMois: true,
        actif: true,
        ordre: true,
        createdAt: true,
      },
    });

    void this.retention
      .notifyNewOffre(created.id, created.libelle)
      .catch((e) =>
        this.logger.warn(
          `rétention new_offre: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );

    return {
      id: created.id,
      code: created.code,
      libelle: created.libelle,
      description: created.description ?? "",
      prix: Number(created.prix),
      dureeMois: created.dureeMois,
      actif: created.actif,
      ordre: created.ordre,
      createdAt: created.createdAt.toISOString(),
    };
  }

  /** Active/désactive une offre d'abonnement (admin). */
  @Patch("offres/:offreId")
  async updateOffre(
    @Param("offreId") offreId: string,
    @Body()
    body: {
      actif?: boolean;
      code?: string;
      libelle?: string;
      description?: string;
      prix?: number;
      dureeMois?: number;
      ordre?: number;
    },
  ) {
    const existing = await this.prisma.offre.findUnique({
      where: { id: offreId },
      select: {
        id: true,
        code: true,
        libelle: true,
        description: true,
        prix: true,
        dureeMois: true,
        ordre: true,
        actif: true,
      },
    });
    if (!existing) throw new BadRequestException("Offre introuvable");

    const data: {
      actif?: boolean;
      code?: string;
      libelle?: string;
      description?: string | null;
      prix?: number;
      dureeMois?: number;
      ordre?: number;
    } = {};

    if (typeof body?.actif === "boolean") data.actif = body.actif;

    if (body.code !== undefined) {
      const rawCode = body.code.trim();
      const base =
        rawCode ||
        this.slugifyServiceLabel(body.libelle?.trim() || existing.libelle);
      data.code = await this.ensureUniqueOffreCode(base, existing.id);
    }
    if (body.libelle !== undefined) {
      const libelle = body.libelle.trim();
      if (!libelle) throw new BadRequestException("Libellé requis");
      data.libelle = libelle;
      if (body.code === undefined) {
        data.code = await this.ensureUniqueOffreCode(
          this.slugifyServiceLabel(libelle),
          existing.id,
        );
      }
    }
    if (body.description !== undefined) {
      data.description = body.description.trim() || null;
    }
    if (body.prix !== undefined) {
      const prix = Number(body.prix);
      if (!Number.isFinite(prix) || prix < 0)
        throw new BadRequestException("Prix invalide");
      data.prix = prix;
    }
    if (body.dureeMois !== undefined) {
      const dureeMois = Number(body.dureeMois);
      if (!Number.isInteger(dureeMois) || dureeMois <= 0) {
        throw new BadRequestException("Durée (mois) invalide");
      }
      data.dureeMois = dureeMois;
    }
    if (body.ordre !== undefined) {
      const ordre = Number(body.ordre);
      if (!Number.isFinite(ordre))
        throw new BadRequestException("Ordre invalide");
      data.ordre = ordre;
    }
    if (Object.keys(data).length === 0) {
      throw new BadRequestException("Aucune modification");
    }

    const updated = await this.prisma.offre.update({
      where: { id: offreId },
      data,
      select: {
        id: true,
        code: true,
        libelle: true,
        description: true,
        prix: true,
        dureeMois: true,
        actif: true,
        ordre: true,
        createdAt: true,
      },
    });

    return {
      id: updated.id,
      code: updated.code,
      libelle: updated.libelle,
      description: updated.description ?? "",
      prix: Number(updated.prix),
      dureeMois: updated.dureeMois,
      actif: updated.actif,
      ordre: updated.ordre,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  /** Liste des abonnements prestataires (admin). */
  @Get("abonnements")
  async listAbonnements(
    @Query("statut") statut?: string,
    @Query("search") search?: string,
    @Query("limit") limit?: string,
    @Query("offset") offset?: string,
  ) {
    const statutNorm =
      statut === "actif" || statut === "expire" || statut === "all"
        ? statut
        : "all";
    return this.abonnements.listForAdmin({
      statut: statutNorm,
      search,
      limit: limit != null ? Number(limit) : undefined,
      offset: offset != null ? Number(offset) : undefined,
    });
  }

  /** Vérifie si PayDunya a confirmé le paiement (abonnement créé côté serveur). */
  @Get("abonnements/paydunya-invoice-paid")
  async abonnementPaydunyaInvoicePaid(
    @Query("prestataireId") prestataireId: string,
    @Query("invoiceToken") invoiceToken: string,
  ) {
    if (!prestataireId?.trim() || !invoiceToken?.trim()) {
      throw new BadRequestException("prestataireId et invoiceToken requis");
    }
    return this.abonnements.adminIsInvoicePaid(
      prestataireId.trim(),
      invoiceToken.trim(),
    );
  }

  /** Renouvellement d’abonnement (admin) — cash, Wave ou Orange Money. */
  @Post("abonnements/:prestataireId/enregistrer-paiement")
  async enregistrerPaiementAbonnement(
    @Param("prestataireId") prestataireId: string,
    @Body() body: AdminRenouvelerAbonnementDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    return this.abonnements.adminRenouvelerAbonnement({
      prestataireId,
      offreId: body.offreId,
      adminUserId: user.userId,
      method: body.method,
      telephone: body.telephone,
    });
  }

  /** Expire manuellement un abonnement (admin). */
  @Patch("abonnements/:abonnementId/expirer")
  async expirerAbonnement(@Param("abonnementId") abonnementId: string) {
    return this.abonnements.adminExpirerAbonnement(abonnementId);
  }

  private async ensureUniqueOffreCode(
    base: string,
    excludeOffreId?: string,
  ): Promise<string> {
    let code = base;
    let n = 0;
    while (true) {
      const row = await this.prisma.offre.findUnique({
        where: { code },
        select: { id: true },
      });
      if (!row || row.id === excludeOffreId) return code;
      n += 1;
      code = `${base}-${n}`;
    }
  }
}
