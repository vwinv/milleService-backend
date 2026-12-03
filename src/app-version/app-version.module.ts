import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { AppVersionController } from "./app-version.controller.js";
import { AppVersionService } from "./app-version.service.js";

@Module({
  imports: [PrismaModule],
  controllers: [AppVersionController],
  providers: [AppVersionService],
  exports: [AppVersionService],
})
export class AppVersionModule {}
