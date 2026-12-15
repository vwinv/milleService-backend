import { Module, forwardRef } from "@nestjs/common";
import { AbonnementsController } from "./abonnements.controller.js";
import { AbonnementsService } from "./abonnements.service.js";
import { PrismaModule } from "../prisma/prisma.module.js";
import { WalletsModule } from "../wallets/wallets.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { PaydunyaModule } from "../paydunya/paydunya.module.js";
import { TouchpayModule } from "../touchpay/touchpay.module.js";

@Module({
  imports: [
    PrismaModule,
    WalletsModule,
    forwardRef(() => SamirPayModule),
    forwardRef(() => TouchpayModule),
    PaydunyaModule,
  ],
  controllers: [AbonnementsController],
  providers: [AbonnementsService],
  exports: [AbonnementsService],
})
export class AbonnementsModule {}
