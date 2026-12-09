import { Body, Controller, Get, Post, Query } from "@nestjs/common";
import { RhContratsService } from "./rh-contrats.service.js";

@Controller("rh/contrats")
export class RhContratsController {
  constructor(private readonly rhContrats: RhContratsService) {}

  @Get("suivi")
  getSuivi(@Query("token") token?: string) {
    return this.rhContrats.getSuiviPublic(String(token || ""));
  }

  @Post("suivi/signer")
  signer(@Body() body: { token?: string; signatureUrl?: string }) {
    return this.rhContrats.signerPublic(body ?? {});
  }
}
