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
  Res,
} from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import { TouchpayService } from "./touchpay.service.js";

@Controller()
export class TouchpayController {
  constructor(private readonly touchpay: TouchpayService) {}

  private readonly logger = new Logger(TouchpayController.name);

  /**
   * Le callback TouchPay n'est pas signé : on protège l'URL par un secret
   * (TOUCHPAY_CALLBACK_SECRET) à saisir dans l'URL configurée chez InTouch :
   *   {PUBLIC_API_URL}/webhooks/touchpay/{secret}   ou   …/webhooks/touchpay?k={secret}
   * En production, sans secret configuré, tout callback est refusé
   * (sinon n'importe qui pourrait déclarer une commande payée).
   */
  private assertCallbackSecret(provided: string | undefined) {
    const expected = process.env.TOUCHPAY_CALLBACK_SECRET?.trim() ?? "";
    if (!expected) {
      if (process.env.NODE_ENV === "production") {
        this.logger.error(
          "Callback TouchPay refusé : TOUCHPAY_CALLBACK_SECRET non défini en production",
        );
        throw new ForbiddenException("Callback non autorisé");
      }
      return;
    }
    const a = Buffer.from(String(provided ?? ""));
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.logger.warn("Callback TouchPay refusé : secret invalide");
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
    const payload = this.touchpay.parseCallback(cleanQuery, body);
    const result = await this.touchpay.handleCallback(payload);
    return { success: true, ...result };
  }

  @Post("webhooks/touchpay")
  webhook(@Query() query: Record<string, unknown>, @Body() body: unknown) {
    return this.processCallback(String(query.k ?? ""), query, body);
  }

  @Post("webhooks/touchpay/:secret")
  webhookWithSecret(
    @Param("secret") secret: string,
    @Query() query: Record<string, unknown>,
    @Body() body: unknown,
  ) {
    return this.processCallback(secret, query, body);
  }

  @Get("webhooks/touchpay")
  webhookGet(@Query() query: Record<string, unknown>) {
    return this.processCallback(String(query.k ?? ""), query, undefined);
  }

  @Get("webhooks/touchpay/:secret")
  webhookGetWithSecret(
    @Param("secret") secret: string,
    @Query() query: Record<string, unknown>,
  ) {
    return this.processCallback(secret, query, undefined);
  }

  /** Page HTML qui charge le JS TouchPay et lance SendPaymentInfos. */
  @Get("touchpay/checkout/:orderId")
  async checkout(@Param("orderId") orderId: string, @Res() res: Response) {
    const params = await this.touchpay.buildCheckoutParams(orderId);
    const html = this.touchpay.renderCheckoutHtml(params);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.send(html);
  }

  @Get("touchpay/result/success")
  @Header("Content-Type", "text/html; charset=utf-8")
  success(@Query("order") order = "") {
    return this.touchpay.renderResultHtml(true, order);
  }

  @Get("touchpay/result/failed")
  @Header("Content-Type", "text/html; charset=utf-8")
  failed(@Query("order") order = "") {
    return this.touchpay.renderResultHtml(false, order);
  }
}
