import { Controller, Get } from "@nestjs/common";
import { PaydunyaService } from "../paydunya/paydunya.service.js";
import { TouchpayService } from "../touchpay/touchpay.service.js";
import { SamirPayService } from "../samirpay/samirpay.service.js";
import { resolvePaymentProvider } from "../config/payment-provider.js";

/** Endpoint public : l'app / le backoffice adaptent l'écran de paiement au prestataire actif. */
@Controller("paiement")
export class PaymentConfigController {
  constructor(
    private readonly paydunya: PaydunyaService,
    private readonly touchpay: TouchpayService,
    private readonly samirpay: SamirPayService,
  ) {}

  @Get("config")
  config() {
    const provider = resolvePaymentProvider({
      paydunya: this.paydunya.isConfigured(),
      touchpay: this.touchpay.isConfigured(),
      samirpay: this.samirpay.isConfigured(),
    });
    return {
      provider,
      /** true = plateforme externe (page de paiement hébergée) : pas de choix Wave / OM / Free dans l'app. */
      externalCheckout: provider === "touchpay",
    };
  }
}
