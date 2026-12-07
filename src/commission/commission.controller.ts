import { Controller, Get } from "@nestjs/common";
import { CommissionService } from "./commission.service.js";

/** Endpoint public — l’app mobile charge le taux de commission. */
@Controller("app")
export class CommissionController {
  constructor(private readonly commission: CommissionService) {}

  @Get("commission-settings")
  getSettings() {
    return this.commission.getPublicSnapshot();
  }
}
