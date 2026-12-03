import { Module } from "@nestjs/common";
import { FxRatesModule } from "../fx-rates/fx-rates.module.js";
import { PrismaModule } from "../prisma/prisma.module.js";
import { StripeService } from "./stripe.service.js";

@Module({
  imports: [PrismaModule, FxRatesModule],
  providers: [StripeService],
  exports: [StripeService],
})
export class StripeModule {}
