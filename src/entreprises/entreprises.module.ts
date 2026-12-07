import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { PointsModule } from "../points/points.module.js";
import { MailModule } from "../mail/mail.module.js";
import { StripeModule } from "../stripe/stripe.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { AdminAuditModule } from "../admin/admin-audit.module.js";
import { EntreprisesService } from "./entreprises.service.js";
import { EntreprisesBillingService } from "./entreprises-billing.service.js";
import { EntreprisesController } from "./entreprises.controller.js";
import { EntreprisesAdminController } from "./entreprises-admin.controller.js";

@Module({
  imports: [
    PrismaModule,
    PointsModule,
    MailModule,
    StripeModule,
    SamirPayModule,
    NotificationsModule,
    WalletsModule,
    AdminAuditModule,
  ],
  controllers: [EntreprisesController, EntreprisesAdminController],
  providers: [EntreprisesService, EntreprisesBillingService],
  exports: [EntreprisesService, EntreprisesBillingService],
})
export class EntreprisesModule {}
