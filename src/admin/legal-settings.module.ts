import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { LegalSettingsService } from "./legal-settings.service.js";

@Module({
  imports: [PrismaModule],
  providers: [LegalSettingsService],
  exports: [LegalSettingsService],
})
export class LegalSettingsModule {}
