import { Module, forwardRef } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { JwtStrategy } from "./strategies/jwt.strategy.js";
import { GeocodingModule } from "../geocoding/geocoding.module.js";
import { AbonnementsModule } from "../abonnements/abonnements.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { PointsModule } from "../points/points.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { MailModule } from "../mail/mail.module.js";
import { SmsModule } from "../sms/sms.module.js";
import { requireJwtSecret } from "../config/require-jwt-secret.js";

@Module({
  imports: [
    GeocodingModule,
    AbonnementsModule,
    WalletsModule,
    PointsModule,
    MailModule,
    SmsModule,
    forwardRef(() => NotificationsModule),
    PassportModule.register({ defaultStrategy: "jwt" }),
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: requireJwtSecret(),
        signOptions: { expiresIn: "24h" },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy],
  exports: [AuthService, JwtModule],
})
export class AuthModule {}
