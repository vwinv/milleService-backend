import { Module } from "@nestjs/common";
import { NotificationsController } from "./notifications.controller.js";
import { NotificationsService } from "./notifications.service.js";
import { RetentionNotificationsService } from "./retention-notifications.service.js";

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, RetentionNotificationsService],
  exports: [NotificationsService, RetentionNotificationsService],
})
export class NotificationsModule {}
