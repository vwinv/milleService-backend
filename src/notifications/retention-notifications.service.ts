import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service.js";
import { NotificationsService } from "./notifications.service.js";
import { ParticulierStatut, Role } from "../../generated/prisma/client.js";
import {
  CAMPAIGN_COPY,
  INACTIVITY_SCHEDULE,
  MARKETING_HOUR_END,
  MARKETING_HOUR_START,
  MARKETING_MAX_PER_WEEK,
  NO_DEMANDE_DELAY_MS,
  RESETABLE_ON_ACTIVITY_KEYS,
  RetentionCampaignKey,
  SERVICE_BROWSE_NUDGE_DELAY_MS,
  copyForNewOffer,
  copyForNewService,
  newOffreCampaignKey,
  newServiceCampaignKey,
  type CampaignCopy,
  type CampaignKind,
} from "./retention-campaigns.js";

@Injectable()
export class RetentionNotificationsService {
  private readonly logger = new Logger(RetentionNotificationsService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  private isEnabled(): boolean {
    const raw = (process.env.RETENTION_NOTIFICATIONS_ENABLED ?? "true")
      .trim()
      .toLowerCase();
    return raw !== "0" && raw !== "false" && raw !== "off";
  }

  /** Facteur de compression des délais (ex: 1440 → 1 jour ≈ 1 min) pour tests. */
  private delayScale(): number {
    const n = Number(process.env.RETENTION_DELAY_SCALE ?? "1");
    if (!Number.isFinite(n) || n <= 0) return 1;
    return n;
  }

  private scaledMs(ms: number): number {
    return Math.max(1_000, Math.round(ms / this.delayScale()));
  }

  private isMarketingWindow(now = new Date()): boolean {
    // Afrique/Dakar = UTC (pas d'heure d'été).
    const hour = now.getUTCHours();
    return hour >= MARKETING_HOUR_START && hour < MARKETING_HOUR_END;
  }

  /**
   * Accueil immédiat à l'inscription (transactionnel).
   * Les relances 24h / inactivité sont évaluées par le cron.
   */
  async onUserRegistered(userId: string): Promise<void> {
    if (!this.isEnabled()) return;
    const now = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { lastActiveAt: now },
    });
    await this.trySendCampaign(userId, RetentionCampaignKey.WELCOME, {
      forceOutsideMarketingWindow: true,
    });
  }

  /**
   * Action significative : met à jour lastActiveAt et annule les relances
   * d'inactivité / « aucune demande » en attente pour ce cycle.
   */
  async onSignificantActivity(
    userId: string,
    meta?: { reason?: string },
  ): Promise<void> {
    if (!userId) return;
    const now = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { lastActiveAt: now },
    });
    const deleted = await this.prisma.notificationCampaignSend.deleteMany({
      where: {
        userId,
        campaignKey: { in: RESETABLE_ON_ACTIVITY_KEYS },
        status: { in: ["skipped", "cancelled"] },
      },
    });
    // Les envois déjà « sent » restent en historique ; on les retire aussi
    // pour permettre une nouvelle séquence d'inactivité après une vraie reprise.
    const resetSent = await this.prisma.notificationCampaignSend.deleteMany({
      where: {
        userId,
        campaignKey: { in: [...INACTIVITY_SCHEDULE.map((s) => s.key)] },
        status: "sent",
      },
    });
    // no_demande_24h : une fois la 1ère demande faite, on marque comme cancelled
    // pour ne plus jamais la renvoyer (si pas déjà sent).
    if (meta?.reason === "demande_created") {
      await this.prisma.notificationCampaignSend.upsert({
        where: {
          userId_campaignKey: {
            userId,
            campaignKey: RetentionCampaignKey.NO_DEMANDE_24H,
          },
        },
        create: {
          userId,
          campaignKey: RetentionCampaignKey.NO_DEMANDE_24H,
          status: "cancelled",
          meta: { reason: "demande_created" },
        },
        update: {
          status: "cancelled",
          meta: { reason: "demande_created" },
        },
      });
    }
    if (process.env.NODE_ENV !== "test") {
      this.logger.debug(
        `activity userId=${userId} reason=${meta?.reason ?? "—"} ` +
          `clearedSkipped=${deleted.count} resetInactivitySent=${resetSent.count}`,
      );
    }
  }

  /** Heartbeat léger (ouverture app) — pas de reset agressif des campagnes déjà envoyées. */
  async touchActivity(userId: string): Promise<void> {
    if (!userId) return;
    const now = new Date();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { lastActiveAt: true },
    });
    // Throttle : ignore si déjà actif dans les 30 dernières minutes.
    if (
      user?.lastActiveAt &&
      now.getTime() - user.lastActiveAt.getTime() < 30 * 60 * 1000
    ) {
      return;
    }
    await this.onSignificantActivity(userId, { reason: "app_open" });
  }

  async trackServiceBrowse(
    userId: string,
    opts: { serviceId?: string | null; cataloguePrestationId?: string | null },
  ): Promise<{ id: string }> {
    await this.touchActivity(userId);
    const event = await this.prisma.serviceBrowseEvent.create({
      data: {
        userId,
        serviceId: opts.serviceId?.trim() || null,
        cataloguePrestationId: opts.cataloguePrestationId?.trim() || null,
      },
      select: { id: true },
    });
    return event;
  }

  async setMarketingPushEnabled(
    userId: string,
    enabled: boolean,
  ): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { marketingPushEnabled: enabled },
    });
  }

  /** Diffusion marketing à la publication d'une offre d'abonnement. */
  async notifyNewOffre(offreId: string, libelle: string): Promise<void> {
    if (!this.isEnabled()) return;
    if (!this.isMarketingWindow()) {
      this.logger.log(
        `new_offre ${offreId} hors fenêtre marketing → report au prochain cron`,
      );
      // Le cron ne gère pas encore le queue différé ; on envoie seulement dans la fenêtre.
      // Pour ne pas perdre l'event, on tente quand même hors fenêtre uniquement si
      // RETENTION_FORCE_NEW_OFFER=true.
      if ((process.env.RETENTION_FORCE_NEW_OFFER ?? "").toLowerCase() !== "true") {
        return;
      }
    }
    const copy = copyForNewOffer(libelle);
    const key = newOffreCampaignKey(offreId);
    await this.broadcastMarketingToParticuliers(key, copy, {
      offreId,
    });
  }

  /** Diffusion marketing à la publication d'un nouveau service catalogue. */
  async notifyNewService(serviceId: string, libelle: string): Promise<void> {
    if (!this.isEnabled()) return;
    if (
      !this.isMarketingWindow() &&
      (process.env.RETENTION_FORCE_NEW_OFFER ?? "").toLowerCase() !== "true"
    ) {
      this.logger.log(
        `new_service ${serviceId} hors fenêtre marketing → skip immédiat`,
      );
      return;
    }
    const copy = copyForNewService(libelle);
    const key = newServiceCampaignKey(serviceId);
    await this.broadcastMarketingToParticuliers(key, copy, { serviceId });
  }

  private async broadcastMarketingToParticuliers(
    campaignKey: string,
    copy: CampaignCopy,
    data: Record<string, unknown>,
  ): Promise<void> {
    const users = await this.prisma.user.findMany({
      where: {
        role: Role.PARTICULIER,
        marketingPushEnabled: true,
        fcmToken: { not: null },
        particulier: { is: { statut: ParticulierStatut.ACTIF } },
      },
      select: { id: true },
      take: 5_000,
    });
    let sent = 0;
    for (const u of users) {
      const ok = await this.trySendCampaign(u.id, campaignKey, {
        copy,
        data,
        forceOutsideMarketingWindow: true,
      });
      if (ok) sent += 1;
    }
    this.logger.log(
      `broadcast ${campaignKey} → ${sent}/${users.length} envois`,
    );
  }

  @Cron(CronExpression.EVERY_10_MINUTES)
  async handleCron(): Promise<void> {
    if (!this.isEnabled()) return;
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.processDueCampaigns();
      if (
        summary.welcomeSkipped +
          summary.noDemande +
          summary.inactivity +
          summary.browseNudges >
        0
      ) {
        this.logger.log(
          `rétention cron: noDemande=${summary.noDemande} inactivity=${summary.inactivity} browse=${summary.browseNudges}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Échec cron rétention: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.running = false;
    }
  }

  async processDueCampaigns(): Promise<{
    welcomeSkipped: number;
    noDemande: number;
    inactivity: number;
    browseNudges: number;
  }> {
    const now = new Date();
    let noDemande = 0;
    let inactivity = 0;
    let browseNudges = 0;

    // --- Aucune demande 24 h après inscription ---
    const noDemandeDelay = this.scaledMs(NO_DEMANDE_DELAY_MS);
    const registeredBefore = new Date(now.getTime() - noDemandeDelay);
    const candidatesNoDemande = await this.prisma.user.findMany({
      where: {
        role: Role.PARTICULIER,
        createdAt: { lte: registeredBefore },
        marketingPushEnabled: true,
        fcmToken: { not: null },
        particulier: {
          is: {
            statut: ParticulierStatut.ACTIF,
            prestations: { none: {} },
          },
        },
        campaignSends: {
          none: {
            campaignKey: RetentionCampaignKey.NO_DEMANDE_24H,
          },
        },
      },
      select: { id: true },
      take: 200,
    });
    for (const u of candidatesNoDemande) {
      const ok = await this.trySendCampaign(
        u.id,
        RetentionCampaignKey.NO_DEMANDE_24H,
      );
      if (ok) noDemande += 1;
    }

    // --- Calendrier d'inactivité J+1 … J+30 ---
    for (const step of INACTIVITY_SCHEDULE) {
      const afterMs = this.scaledMs(step.afterMs);
      // Fenêtre : lastActiveAt <= now - afterMs, et pas trop vieux pour le cran suivant
      // (évite d'envoyer J+1 et J+3 le même passage pour un user inactif depuis longtemps).
      const dueBefore = new Date(now.getTime() - afterMs);
      const nextStep = INACTIVITY_SCHEDULE.find((s) => s.afterMs > step.afterMs);
      const dueAfter = nextStep
        ? new Date(now.getTime() - this.scaledMs(nextStep.afterMs))
        : new Date(0);

      const idleUsers = await this.prisma.user.findMany({
        where: {
          role: Role.PARTICULIER,
          marketingPushEnabled: true,
          fcmToken: { not: null },
          lastActiveAt: {
            not: null,
            lte: dueBefore,
            gt: dueAfter,
          },
          particulier: { is: { statut: ParticulierStatut.ACTIF } },
          campaignSends: {
            none: { campaignKey: step.key },
          },
        },
        select: { id: true },
        take: 200,
      });
      for (const u of idleUsers) {
        const ok = await this.trySendCampaign(u.id, step.key);
        if (ok) inactivity += 1;
      }
    }

    // --- Consultation service sans demande ---
    const browseDelay = this.scaledMs(SERVICE_BROWSE_NUDGE_DELAY_MS);
    const browseBefore = new Date(now.getTime() - browseDelay);
    const browseEvents = await this.prisma.serviceBrowseEvent.findMany({
      where: {
        nudgeSentAt: null,
        browsedAt: { lte: browseBefore },
        user: {
          role: Role.PARTICULIER,
          marketingPushEnabled: true,
          fcmToken: { not: null },
          particulier: { is: { statut: ParticulierStatut.ACTIF } },
        },
      },
      select: {
        id: true,
        userId: true,
        serviceId: true,
        browsedAt: true,
      },
      take: 200,
      orderBy: { browsedAt: "asc" },
    });

    for (const ev of browseEvents) {
      // Annuler si une demande a été créée après la consultation.
      const particulier = await this.prisma.particulier.findUnique({
        where: { userId: ev.userId },
        select: { id: true },
      });
      if (particulier) {
        const demandeAfter = await this.prisma.prestation.findFirst({
          where: {
            particulierId: particulier.id,
            createdAt: { gte: ev.browsedAt },
          },
          select: { id: true },
        });
        if (demandeAfter) {
          await this.prisma.serviceBrowseEvent.update({
            where: { id: ev.id },
            data: { nudgeSentAt: now },
          });
          continue;
        }
      }

      // Un seul nudge browse / 7 jours par user.
      const recentNudge = await this.prisma.serviceBrowseEvent.findFirst({
        where: {
          userId: ev.userId,
          nudgeSentAt: {
            gte: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
          },
        },
        select: { id: true },
      });
      if (recentNudge) {
        await this.prisma.serviceBrowseEvent.update({
          where: { id: ev.id },
          data: { nudgeSentAt: now },
        });
        continue;
      }

      const ok = await this.trySendCampaign(
        ev.userId,
        `${RetentionCampaignKey.SERVICE_BROWSE_NUDGE}:${ev.id}`,
        {
          copy: CAMPAIGN_COPY[RetentionCampaignKey.SERVICE_BROWSE_NUDGE],
          data: { serviceId: ev.serviceId, browseEventId: ev.id },
        },
      );
      await this.prisma.serviceBrowseEvent.update({
        where: { id: ev.id },
        data: { nudgeSentAt: now },
      });
      if (ok) browseNudges += 1;
    }

    return { welcomeSkipped: 0, noDemande, inactivity, browseNudges };
  }

  /**
   * Envoi idempotent d'une campagne. Retourne true si réellement envoyée.
   */
  async trySendCampaign(
    userId: string,
    campaignKey: string,
    opts?: {
      copy?: CampaignCopy;
      data?: Record<string, unknown>;
      forceOutsideMarketingWindow?: boolean;
    },
  ): Promise<boolean> {
    const baseKey = campaignKey.startsWith(
      `${RetentionCampaignKey.SERVICE_BROWSE_NUDGE}:`,
    )
      ? RetentionCampaignKey.SERVICE_BROWSE_NUDGE
      : campaignKey.startsWith("new_offre:")
        ? "new_offre"
        : campaignKey.startsWith("new_service:")
          ? "new_service"
          : campaignKey;

    const copy =
      opts?.copy ??
      CAMPAIGN_COPY[baseKey] ??
      CAMPAIGN_COPY[campaignKey];
    if (!copy) {
      this.logger.warn(`Campagne inconnue: ${campaignKey}`);
      return false;
    }

    const existing = await this.prisma.notificationCampaignSend.findUnique({
      where: {
        userId_campaignKey: { userId, campaignKey },
      },
      select: { id: true, status: true },
    });
    if (existing?.status === "sent" || existing?.status === "cancelled") {
      return false;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        fcmToken: true,
        marketingPushEnabled: true,
        role: true,
      },
    });
    if (!user?.fcmToken) {
      // Pas de skip permanent : réessayer quand le token sera enregistré.
      return false;
    }

    if (copy.kind === "marketing") {
      if (!user.marketingPushEnabled) {
        await this.recordCampaign(userId, campaignKey, "skipped", {
          reason: "marketing_disabled",
        });
        return false;
      }
      if (!opts?.forceOutsideMarketingWindow && !this.isMarketingWindow()) {
        return false; // réessayer au prochain cron
      }
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const marketingSent = await this.prisma.notificationCampaignSend.count({
        where: {
          userId,
          status: "sent",
          createdAt: { gte: weekAgo },
          OR: [
            {
              campaignKey: {
                in: [
                  RetentionCampaignKey.NO_DEMANDE_24H,
                  RetentionCampaignKey.INACTIVITY_J1,
                  RetentionCampaignKey.INACTIVITY_J3,
                  RetentionCampaignKey.INACTIVITY_J7,
                  RetentionCampaignKey.INACTIVITY_J15,
                  RetentionCampaignKey.INACTIVITY_J30,
                ],
              },
            },
            { campaignKey: { startsWith: "service_browse_nudge:" } },
            { campaignKey: { startsWith: "new_offre:" } },
            { campaignKey: { startsWith: "new_service:" } },
          ],
        },
      });
      if (marketingSent >= MARKETING_MAX_PER_WEEK) {
        // Cap hebdo : ne pas verrouiller la campagne, réessayer la semaine suivante.
        return false;
      }
    }

    try {
      await this.notifications.sendToUser(userId, {
        title: copy.title,
        body: copy.body,
        type: copy.type,
        data: {
          ...(opts?.data ?? {}),
          campaignKey,
          kind: copy.kind as CampaignKind,
        },
      });
      await this.recordCampaign(userId, campaignKey, "sent", opts?.data ?? null);
      return true;
    } catch (error) {
      this.logger.warn(
        `Échec envoi campagne ${campaignKey} user=${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      await this.recordCampaign(userId, campaignKey, "skipped", {
        reason: "send_error",
      });
      return false;
    }
  }

  private async recordCampaign(
    userId: string,
    campaignKey: string,
    status: "sent" | "skipped" | "cancelled",
    meta: unknown,
  ): Promise<void> {
    await this.prisma.notificationCampaignSend.upsert({
      where: { userId_campaignKey: { userId, campaignKey } },
      create: {
        userId,
        campaignKey,
        status,
        ...(meta != null ? { meta: meta as object } : {}),
      },
      update: {
        status,
        ...(meta != null ? { meta: meta as object } : {}),
      },
    });
  }
}
