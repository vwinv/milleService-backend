import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Logger,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { SamirPayService } from "./samirpay.service.js";

@Controller()
export class SamirPayController {
  constructor(private readonly samirpay: SamirPayService) {}

  private readonly logger = new Logger(SamirPayController.name);

  /**
   * Callback SamirPay (non signé par défaut) : protégez l’URL par un secret
   * (SAMIRPAY_CALLBACK_SECRET) à saisir dans l’URL configurée chez SamirPay :
   *   {PUBLIC_API_URL}/webhooks/samirpay/{secret}   ou   …/webhooks/samirpay?k={secret}
   * En production, sans secret configuré, tout callback est refusé.
   */
  private assertCallbackSecret(provided: string | undefined) {
    const expected = process.env.SAMIRPAY_CALLBACK_SECRET?.trim() ?? "";
    if (!expected) {
      if (process.env.NODE_ENV === "production") {
        this.logger.error(
          "Callback SamirPay refusé : SAMIRPAY_CALLBACK_SECRET non défini en production",
        );
        throw new ForbiddenException("Callback non autorisé");
      }
      return;
    }
    const a = Buffer.from(String(provided ?? ""));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.logger.warn("Callback SamirPay refusé : secret invalide");
      throw new ForbiddenException("Callback non autorisé");
    }
  }

  private async processCallback(
    secret: string | undefined,
    query: Record<string, unknown>,
    body: unknown,
  ) {
    this.assertCallbackSecret(secret);
    const { k: _k, ...cleanQuery } = query;
    void _k;
    const payload = this.samirpay.parseCallback(cleanQuery, body);
    const result = await this.samirpay.handleCallback(payload);
    return { success: true, ...result };
  }

  @Post("webhooks/samirpay")
  webhook(@Query() query: Record<string, unknown>, @Body() body: unknown) {
    return this.processCallback(String(query.k ?? ""), query, body);
  }

  @Post("webhooks/samirpay/:secret")
  webhookWithSecret(
    @Param("secret") secret: string,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.processCallback(secret, query, body);
  }

  @Get("webhooks/samirpay")
  webhookGet(@Query() query: Record<string, unknown>) {
    return this.processCallback(String(query.k ?? ""), query, undefined);
  }

  @Get("webhooks/samirpay/:secret")
  webhookGetWithSecret(
    @Param("secret") secret: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.processCallback(secret, query, undefined);
  }

  @Get("samirpay/result/success")
  @Header("Content-Type", "text/html; charset=utf-8")
  success(@Query("order") order = "") {
    return this.samirpay.renderResultHtml(true, order);
  }

  @Get("samirpay/result/failed")
  @Header("Content-Type", "text/html; charset=utf-8")
  failed(@Query("order") order = "") {
    return this.samirpay.renderResultHtml(false, order);
  }
}
