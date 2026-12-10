import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { AppController } from "./app.controller.js";
import { AppService } from "./app.service.js";
import { PrismaModule } from "./prisma/prisma.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { CloudinaryModule } from "./cloudinary/cloudinary.module.js";
import { DocumentsModule } from "./documents/documents.module.js";
import { PrestatairesModule } from "./prestataires/prestataires.module.js";
import { PrestationsModule } from "./prestations/prestations.module.js";
import { NotificationsModule } from "./notifications/notifications.module.js";
import { GeocodingModule } from "./geocoding/geocoding.module.js";
import { ServicesModule } from "./services/services.module.js";
import { AbonnementsModule } from "./abonnements/abonnements.module.js";
import { WalletsModule } from "./wallets/wallets.module.js";
import { AdminModule } from "./admin/admin.module.js";
import { BetaTesteursModule } from "./beta-testeurs/beta-testeurs.module.js";
import { PointsModule } from "./points/points.module.js";
import { AppVersionModule } from "./app-version/app-version.module.js";
import { PaymentConfigModule } from "./payment-config/payment-config.module.js";
import { FxRatesModule } from "./fx-rates/fx-rates.module.js";
import { CommissionModule } from "./commission/commission.module.js";
import { EntreprisesModule } from "./entreprises/entreprises.module.js";
import { ControlesQualiteModule } from "./controles-qualite/controles-qualite.module.js";
import { TouchpayModule } from "./touchpay/touchpay.module.js";

@Module({
  imports: [
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    CloudinaryModule,
    DocumentsModule,
    PrestatairesModule,
    PrestationsModule,
    NotificationsModule,
    GeocodingModule,
    ServicesModule,
    AbonnementsModule,
    WalletsModule,
    AdminModule,
    BetaTesteursModule,
    PointsModule,
    AppVersionModule,
    PaymentConfigModule,
    FxRatesModule,
    CommissionModule,
    EntreprisesModule,
    ControlesQualiteModule,
    TouchpayModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
