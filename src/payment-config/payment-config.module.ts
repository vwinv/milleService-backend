import { Module } from "@nestjs/common";
import { PaydunyaModule } from "../paydunya/paydunya.module.js";
import { TouchpayModule } from "../touchpay/touchpay.module.js";
import { SamirPayModule } from "../samirpay/samirpay.module.js";
import { PaymentConfigController } from "./payment-config.controller.js";

@Module({
  imports: [PaydunyaModule, TouchpayModule, SamirPayModule],
  controllers: [PaymentConfigController],
})
export class PaymentConfigModule {}
