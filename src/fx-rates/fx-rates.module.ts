import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma/prisma.module.js";
import { FxRatesController } from "./fx-rates.controller.js";
import { FxRatesService } from "./fx-rates.service.js";

@Module({
  imports: [PrismaModule],
  controllers: [FxRatesController],
  providers: [FxRatesService],
  exports: [FxRatesService],
})
export class FxRatesModule {}
