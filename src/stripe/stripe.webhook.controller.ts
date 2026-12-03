import {
  BadRequestException,
  Controller,
  Headers,
  Logger,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { StripeService } from "./stripe.service.js";
import { PrestationsService } from "../prestations/prestations.service.js";

type RequestWithRawBody = Request & { rawBody?: Buffer };

@Controller("webhooks")
export class StripeWebhookController {
  private readonly logger = new Logger(StripeWebhookController.name);

  constructor(
    private readonly stripe: StripeService,
    private readonly prestations: PrestationsService,
  ) {}

  @Post("stripe")
  async handleStripe(
    @Req() req: RequestWithRawBody,
    @Headers("stripe-signature") signature?: string,
  ) {
    if (!signature?.trim()) {
      throw new BadRequestException("Signature Stripe manquante");
    }
    const raw = req.rawBody;
    if (!raw || !Buffer.isBuffer(raw)) {
      throw new BadRequestException(
        "Corps brut Stripe indisponible (rawBody). Vérifiez la config Nest.",
      );
    }

    let event;
    try {
      event = this.stripe.constructWebhookEvent(raw, signature);
    } catch (err) {
      this.logger.warn(
        `Webhook Stripe signature invalide: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadRequestException("Signature Stripe invalide");
    }

    if (event.type === "payment_intent.succeeded") {
      const pi = event.data.object as { id?: string };
      const paymentIntentId = pi.id?.trim() ?? "";
      if (paymentIntentId) {
        const result =
          await this.prestations.settleStripePaymentIntentFromWebhook(
            paymentIntentId,
          );
        this.logger.log(
          `Webhook Stripe payment_intent.succeeded pi=${paymentIntentId} settled=${String(result.settled)}`,
        );
        return { received: true, ...result };
      }
    }

    return { received: true };
  }
}
