import { Controller, Get } from "@nestjs/common";
import { FxRatesService } from "./fx-rates.service.js";

/** Endpoint public — l’app mobile charge les taux d’affichage / paiement. */
@Controller("app")
export class FxRatesController {
  constructor(private readonly fxRates: FxRatesService) {}

  @Get("fx-rates")
  getRates() {
    return this.fxRates.getRates();
  }
}
