import {
  Body,
  Controller,
  Get,
  Logger,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { NotificationsService } from "./notifications.service.js";
import { RetentionNotificationsService } from "./retention-notifications.service.js";
import { RetentionCampaignKey } from "./retention-campaigns.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "../auth/decorators/current-user.decorator.js";

@Controller("notifications")
@UseGuards(JwtAuthGuard)
export class NotificationsController {
  private readonly logger = new Logger(NotificationsController.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly retention: RetentionNotificationsService,
  ) {}

  @Get()
  list(
    @CurrentUser() user: CurrentUserPayload,
    @Query("unreadOnly") unreadOnly?: string,
  ) {
    return this.notifications.listForUser(user.userId, unreadOnly === "true");
  }

  @Patch("mark-read")
  markAllAsRead(@CurrentUser() user: CurrentUserPayload) {
    return this.notifications.markAllAsRead(user.userId);
  }

  /** Heartbeat activité (ouverture / reprise app) — recalcule les relances inactivité. */
  @Patch("activity")
  async touchActivity(@CurrentUser() user: CurrentUserPayload) {
    await this.retention.touchActivity(user.userId);
    return { ok: true };
  }

  /** Consultation d'un service sans demande (relance quelques heures après). */
  @Post("service-browse")
  async trackServiceBrowse(
    @CurrentUser() user: CurrentUserPayload,
    @Body()
    body: { serviceId?: string | null; cataloguePrestationId?: string | null },
  ) {
    const event = await this.retention.trackServiceBrowse(user.userId, {
      serviceId: body?.serviceId,
      cataloguePrestationId: body?.cataloguePrestationId,
    });
    return { ok: true, id: event.id };
  }

  /** Opt-in / opt-out des push marketing (rétention, nouvelles offres). */
  @Patch("marketing-preference")
  async setMarketingPreference(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { enabled?: boolean },
  ) {
    const enabled = body?.enabled !== false;
    await this.retention.setMarketingPushEnabled(user.userId, enabled);
    return { ok: true, marketingPushEnabled: enabled };
  }

  /** Avant toute route `@Patch(':id/...')` pour éviter qu’un segment littéral soit capturé par `:id`. */
  @Patch("fcm-token")
  async registerFcmToken(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { fcmToken: string | null },
  ) {
    const raw = body?.fcmToken;
    const len = raw != null ? String(raw).length : 0;
    this.logger.log(
      `[FCM trace] PATCH /notifications/fcm-token userId=${user.userId} body.fcmToken=${raw == null ? "null" : `présent (len=${len})`}`,
    );
    const res = await this.notifications.registerFcmToken(
      user.userId,
      body?.fcmToken ?? null,
    );
    // Bienvenue souvent skippée à l'inscription (pas encore de token) → renvoyer.
    if (res.updated && raw != null && String(raw).trim().length > 0) {
      await this.notifications.clearSkippedCampaign(
        user.userId,
        RetentionCampaignKey.WELCOME,
      );
      const already = await this.notifications.hasCampaignStatus(
        user.userId,
        RetentionCampaignKey.WELCOME,
        ["sent"],
      );
      if (!already) {
        await this.retention.trySendCampaign(
          user.userId,
          RetentionCampaignKey.WELCOME,
          { forceOutsideMarketingWindow: true },
        );
      }
      await this.retention.touchActivity(user.userId);
    }
    return { ok: true, updated: res.updated };
  }

  @Patch(":id/read")
  markAsRead(@CurrentUser() user: CurrentUserPayload, @Param("id") id: string) {
    return this.notifications.markAsRead(user.userId, id);
  }
}
