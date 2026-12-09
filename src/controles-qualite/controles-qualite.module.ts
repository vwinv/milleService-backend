import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SmsModule } from "../sms/sms.module.js";
import { ControlesQualiteService } from "./controles-qualite.service.js";
import { ControlesQualiteController } from "./controles-qualite.controller.js";

@Module({
  imports: [PrismaModule, AuthModule, NotificationsModule, SmsModule],
  controllers: [ControlesQualiteController],
  providers: [ControlesQualiteService],
  exports: [ControlesQualiteService],
})
export class ControlesQualiteModule {}
