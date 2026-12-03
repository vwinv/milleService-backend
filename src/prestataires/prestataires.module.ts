import { Module } from "@nestjs/common";
import { PrestatairesController } from "./prestataires.controller.js";
import { PrestatairesService } from "./prestataires.service.js";
import { GeocodingModule } from "../geocoding/geocoding.module.js";
import { NotificationsModule } from "../notifications/notifications.module.js";
import { SmsModule } from "../sms/sms.module.js";
import { AbonnementsModule } from "../abonnements/abonnements.module.js";

@Module({
  imports: [GeocodingModule, NotificationsModule, SmsModule, AbonnementsModule],
  controllers: [PrestatairesController],
  providers: [PrestatairesService],
  exports: [PrestatairesService],
})
export class PrestatairesModule {}
