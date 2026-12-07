import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { AbonnementsModule } from "../abonnements/abonnements.module.js";
import { PointsModule } from "../points/points.module.js";
import { PrestatairesModule } from "../prestataires/prestataires.module.js";
import { AppVersionModule } from "../app-version/app-version.module.js";
import { FxRatesModule } from "../fx-rates/fx-rates.module.js";
import { CommissionModule } from "../commission/commission.module.js";
import { MailModule } from "../mail/mail.module.js";
import { SmsModule } from "../sms/sms.module.js";
import { AdminController } from "./admin.controller.js";
import { AdminAuditModule } from "./admin-audit.module.js";
import { SuperviseursService } from "./superviseurs.service.js";
import { PrestatairesInternesService } from "./prestataires-internes.service.js";

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    NotificationsModule,
    WalletsModule,
    SamirPayModule,
    AbonnementsModule,
    PointsModule,
    PrestatairesModule,
    AppVersionModule,
    FxRatesModule,
    CommissionModule,
    AdminAuditModule,
    MailModule,
    SmsModule,
  ],
  controllers: [AdminController],
  providers: [SuperviseursService, PrestatairesInternesService],
})
export class AdminModule {}
