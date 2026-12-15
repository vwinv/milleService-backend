import { Module, forwardRef } from "@nestjs/common";
import { PrestationsController } from "./prestations.controller.js";
import { PrestationsService } from "./prestations.service.js";
import { PrestationsExpirationService } from "./prestations-expiration.service.js";
import { PrestataireActiveAbonnementGuard } from "../auth/guards/prestataire-active-abonnement.guard.js";
import { PrismaModule } from "../prisma/prisma.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { StripeModule } from "../stripe/stripe.module.js";
import { StripeWebhookController } from "../stripe/stripe.webhook.controller.js";
import { AbonnementsModule } from "../abonnements/abonnements.module.js";
import { SmsModule } from "../sms/sms.module.js";
import { PointsModule } from "../points/points.module.js";
import { ControlesQualiteModule } from "../controles-qualite/controles-qualite.module.js";
import { TouchpayModule } from "../touchpay/touchpay.module.js";
import { PaydunyaModule } from "../paydunya/paydunya.module.js";
import { PrestationsPaydunyaWebhookController } from "./prestations-paydunya-webhook.controller.js";

@Module({
  imports: [
    PrismaModule,
    NotificationsModule,
    WalletsModule,
    forwardRef(() => SamirPayModule),
    StripeModule,
    forwardRef(() => AbonnementsModule),
    SmsModule,
    PointsModule,
    ControlesQualiteModule,
    forwardRef(() => TouchpayModule),
    PaydunyaModule,
  ],
  controllers: [
    PrestationsController,
    StripeWebhookController,
    PrestationsPaydunyaWebhookController,
  ],
  providers: [
    PrestationsService,
    PrestationsExpirationService,
    PrestataireActiveAbonnementGuard,
  ],
  exports: [PrestationsService],
})
export class PrestationsModule {}
