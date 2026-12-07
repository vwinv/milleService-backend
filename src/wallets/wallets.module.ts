import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { CommissionModule } from "../commission/commission.module.js";
import { PrestataireActiveAbonnementGuard } from "../auth/guards/prestataire-active-abonnement.guard.js";
import { WalletsService } from "./wallets.service.js";
import { WalletsController } from "./wallets.controller.js";

@Module({
  imports: [PrismaModule, CommissionModule],
  providers: [WalletsService, PrestataireActiveAbonnementGuard],
  controllers: [WalletsController],
  exports: [WalletsService],
})
export class WalletsModule {}
