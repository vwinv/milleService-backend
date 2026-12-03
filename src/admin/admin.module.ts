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
import { AdminController } from "./admin.controller.js";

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
  ],
  controllers: [AdminController],
})
export class AdminModule {}
