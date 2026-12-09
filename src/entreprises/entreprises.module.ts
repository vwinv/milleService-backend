import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { PointsModule } from "../points/points.module.js";
import { MailModule } from "../mail/mail.module.js";
import { StripeModule } from "../stripe/stripe.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { AdminAuditModule } from "../admin/admin-audit.module.js";
import { CloudinaryModule } from "../cloudinary/cloudinary.module.js";
import { LegalSettingsModule } from "../admin/legal-settings.module.js";
import { ControlesQualiteModule } from "../controles-qualite/controles-qualite.module.js";
import { EntreprisesService } from "./entreprises.service.js";
import { EntreprisesBillingService } from "./entreprises-billing.service.js";
import { ContratSouscriptionPdfService } from "./contrat-souscription-pdf.service.js";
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
    CloudinaryModule,
    LegalSettingsModule,
    ControlesQualiteModule,
  ],
  controllers: [EntreprisesController, EntreprisesAdminController],
  providers: [
    EntreprisesService,
    EntreprisesBillingService,
    ContratSouscriptionPdfService,
  ],
  exports: [EntreprisesService, EntreprisesBillingService],
})
export class EntreprisesModule {}
