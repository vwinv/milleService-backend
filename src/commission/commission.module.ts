import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { CommissionController } from "./commission.controller.js";
import { CommissionService } from "./commission.service.js";

@Module({
  imports: [PrismaModule],
  controllers: [CommissionController],
  providers: [CommissionService],
  exports: [CommissionService],
})
export class CommissionModule {}
