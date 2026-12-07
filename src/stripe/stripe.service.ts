import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import Stripe from "stripe";
import { Prisma } from "../../generated/prisma/client.js";
import { FxRatesService } from "../fx-rates/fx-rates.service.js";
import { PrismaService } from "../prisma/prisma.service.js";

const SUPPORTED_CURRENCIES = new Set([
  "xof",
  "xaf",
  "eur",
  "usd",
  "gbp",
]);

const ZERO_DECIMAL = new Set(["xof", "xaf", "jpy", "krw", "vnd", "clp"]);

export type StripePrestationInitResult = {
  paymentIntentId: string;
  clientSecret: string;
  publishableKey: string;
  /** Montant catalogue / métier, toujours en XOF. */
  amountFcfa: number;
  /** Montant majeurs dans la devise Stripe (après conversion). */
  amountMajor: number;
  currency: string;
  orderId: string;
};

export type StripeEntrepriseFactureCheckoutResult = {
  sessionId: string;
  checkoutUrl: string;
  publishableKey: string;
  amountFcfa: number;
  amountMajor: number;
  currency: string;
  orderId: string;
  factureId: string;
};

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);
  private readonly stripe: Stripe | null;
  private readonly publishableKey: string;
  private readonly webhookSecret: string;
  /** Repli serveur uniquement — la devise vient en priorité de l’app. */
  private readonly defaultCurrency: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly fxRates: FxRatesService,
  ) {
    const secret = (process.env.STRIPE_SECRET_KEY ?? "").trim();
    this.publishableKey = (process.env.STRIPE_PUBLISHABLE_KEY ?? "").trim();
    this.webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET ?? "").trim();
    this.defaultCurrency = this.normalizeCurrency(
      process.env.STRIPE_CURRENCY ?? "xof",
    );
    this.stripe = secret
      ? new Stripe(secret, {
          apiVersion: "2026-11-18.endive",
        })
      : null;
  }

  isConfigured(): boolean {
    return Boolean(this.stripe && this.publishableKey);
  }

  getPublishableKey(): string {
    return this.publishableKey;
  }

  getDefaultCurrency(): string {
    return this.defaultCurrency;
  }

  normalizeCurrency(raw?: string | null): string {
    const code = (raw ?? "").trim().toLowerCase();
    if (!code) return this.defaultCurrency || "xof";
    if (!SUPPORTED_CURRENCIES.has(code)) {
      throw new BadRequestException(
        `Devise non supportée: ${code}. Autorisées: ${[...SUPPORTED_CURRENCIES].join(", ")}`,
      );
    }
    return code;
  }

  /**
   * Convertit un montant catalogue XOF vers la devise cible (unités majeures).
   * Utilise les taux admin (`AppFxRates`), avec cache.
   */
  async convertFromXof(amountXof: number, currency: string): Promise<number> {
    const code = this.normalizeCurrency(currency);
    const rates = await this.fxRates.getRates();
    return this.fxRates.convertFromXof(amountXof, code, rates);
  }

  /**
   * Montant Stripe : XOF/XAF sans décimales → montant entier.
   * Autres devises → cents (×100) en conservant les décimales majeures.
   */
  toStripeAmount(amountMajor: number, currency: string): number {
    if (ZERO_DECIMAL.has(currency)) {
      return Math.max(0, Math.round(amountMajor));
    }
    return Math.max(0, Math.round(amountMajor * 100));
  }

  fromStripeAmount(stripeAmount: number, currency: string): number {
    if (ZERO_DECIMAL.has(currency)) return Math.round(stripeAmount);
    return stripeAmount / 100;
  }

  /** Tolérance de comparaison (unités majeures) selon la devise. */
  amountTolerance(currency: string): number {
    return ZERO_DECIMAL.has(currency) ? 1 : 0.02;
  }

  private client(): Stripe {
    if (!this.stripe) {
      throw new ServiceUnavailableException(
        "Paiement Stripe non configuré sur le serveur",
      );
    }
    return this.stripe;
  }

  async createPrestationPaymentIntent(input: {
    amountFcfa: number;
    orderId: string;
    description: string;
    currency?: string | null;
    metadata: Record<string, string>;
  }): Promise<StripePrestationInitResult> {
    const stripe = this.client();
    if (!this.publishableKey) {
      throw new ServiceUnavailableException(
        "Clé publique Stripe manquante (STRIPE_PUBLISHABLE_KEY)",
      );
    }

    const currency = this.normalizeCurrency(input.currency);
    const amountMajor = await this.convertFromXof(input.amountFcfa, currency);
    const amount = this.toStripeAmount(amountMajor, currency);
    if (amount <= 0) {
      throw new ServiceUnavailableException("Montant Stripe invalide");
    }

    const pi = await stripe.paymentIntents.create({
      amount,
      currency,
      description: input.description.slice(0, 500),
      automatic_payment_methods: { enabled: true },
      metadata: {
        ...input.metadata,
        orderId: input.orderId,
        currency,
        amountFcfa: String(Math.round(input.amountFcfa)),
        amountMajor: String(amountMajor),
        amountStripe: String(amount),
      },
    });

    if (!pi.client_secret) {
      throw new ServiceUnavailableException(
        "Stripe n'a pas renvoyé de client_secret",
      );
    }

    await this.prisma.samirPaymentIntent.create({
      data: {
        orderId: input.orderId,
        transactionId: pi.id,
        kind: "stripe_prestation",
        amountFcfa: Math.round(input.amountFcfa),
        checkoutUrl: null,
        meta: {
          kind: "stripe_prestation",
          paymentIntentId: pi.id,
          currency,
          amountMajor,
          amountStripe: amount,
          ...input.metadata,
          catalogGrossFcfa: Number(
            input.metadata.catalogGrossFcfa ?? input.amountFcfa,
          ),
          pointsUtilises: Number(input.metadata.pointsUtilises ?? 0),
        } as Prisma.InputJsonValue,
      },
    });

    this.logger.log(
      `Stripe PI créé id=${pi.id} orderId=${input.orderId} xof=${Math.round(input.amountFcfa)} → ${amount} ${currency} (major=${amountMajor})`,
    );

    return {
      paymentIntentId: pi.id,
      clientSecret: pi.client_secret,
      publishableKey: this.publishableKey,
      amountFcfa: Math.round(input.amountFcfa),
      amountMajor,
      currency,
      orderId: input.orderId,
    };
  }

  async findIntent(token: string) {
    const t = token.trim();
    if (!t) return null;
    return this.prisma.samirPaymentIntent.findFirst({
      where: {
        kind: "stripe_prestation",
        OR: [{ orderId: t }, { transactionId: t }],
      },
    });
  }

  async findEntrepriseFactureIntent(token: string) {
    const t = token.trim();
    if (!t) return null;
    return this.prisma.samirPaymentIntent.findFirst({
      where: {
        kind: "stripe_entreprise_facture",
        OR: [{ orderId: t }, { transactionId: t }],
      },
    });
  }

  /**
   * Checkout Stripe pour factures espace entreprise.
   * - card → CB Stripe
   * - bank_transfer → virement SEPA (customer_balance), repli carte si indisponible
   * Montant catalogue toujours en XOF, Checkout en EUR.
   */
  async createEntrepriseFactureCheckout(input: {
    amountFcfa: number;
    factureId: string;
    description: string;
    successUrl: string;
    cancelUrl: string;
    customerEmail?: string | null;
    method?: "card" | "bank_transfer";
    metadata?: Record<string, string>;
  }): Promise<StripeEntrepriseFactureCheckoutResult> {
    const stripe = this.client();
    if (!this.publishableKey) {
      throw new ServiceUnavailableException(
        "Clé publique Stripe manquante (STRIPE_PUBLISHABLE_KEY)",
      );
    }

    const amountFcfa = Math.round(input.amountFcfa);
    if (amountFcfa <= 0) {
      throw new BadRequestException("Montant facture invalide");
    }

    const factureId = input.factureId.trim();
    if (!factureId) {
      throw new BadRequestException("Référence facture manquante");
    }

    const successUrl = input.successUrl.trim();
    const cancelUrl = input.cancelUrl.trim();
    if (!successUrl || !cancelUrl) {
      throw new BadRequestException("URL de retour Stripe manquante");
    }
    if (!successUrl.includes("{CHECKOUT_SESSION_ID}")) {
      throw new BadRequestException(
        "successUrl doit contenir {CHECKOUT_SESSION_ID}",
      );
    }

    const payMethod = input.method === "card" ? "card" : "bank_transfer";

    // Stripe Checkout entreprise = EUR (CB + SEPA)
    const currency = "eur";
    const amountMajor = await this.convertFromXof(amountFcfa, currency);
    const amount = this.toStripeAmount(amountMajor, currency);
    if (amount <= 0) {
      throw new ServiceUnavailableException("Montant Stripe invalide");
    }

    const orderId = `ent_fac_${factureId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${Date.now()}`;
    const description = input.description.slice(0, 120) || `Facture ${factureId}`;
    const payLabel = payMethod === "card" ? "Carte bancaire" : "Virement";
    const metaBase = {
      kind: "stripe_entreprise_facture",
      factureId,
      orderId,
      amountFcfa: String(amountFcfa),
      amountMajor: String(amountMajor),
      currency,
      method: payMethod,
      ...(input.metadata ?? {}),
    };

    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
      {
        quantity: 1,
        price_data: {
          currency,
          unit_amount: amount,
          product_data: {
            name: description,
            description: `${payLabel} Stripe · ${factureId} · ${amountFcfa} FCFA`,
          },
        },
      },
    ];

    const common: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      customer_email: input.customerEmail?.trim() || undefined,
      line_items: lineItems,
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: metaBase,
      locale: "fr",
    };

    const piMeta = {
      kind: "stripe_entreprise_facture",
      factureId,
      orderId,
      amountFcfa: String(amountFcfa),
      method: payMethod,
    };

    let session: Stripe.Checkout.Session;
    let usedMethod: "card" | "bank_transfer" = payMethod;

    if (payMethod === "card") {
      session = await stripe.checkout.sessions.create({
        ...common,
        allowed_payment_method_types: ["card"],
        payment_intent_data: { metadata: piMeta },
      });
    } else {
      try {
        session = await stripe.checkout.sessions.create({
          ...common,
          customer_creation: "always",
          allowed_payment_method_types: ["customer_balance"],
          payment_method_options: {
            customer_balance: {
              funding_type: "bank_transfer",
              bank_transfer: {
                type: "eu_bank_transfer",
                eu_bank_transfer: { country: "FR" },
              },
            },
          },
          payment_intent_data: { metadata: piMeta },
        });
      } catch (err) {
        // Compte Stripe sans virement SEPA → repli carte.
        this.logger.warn(
          `Checkout virement SEPA indisponible, repli carte: ${err instanceof Error ? err.message : String(err)}`,
        );
        usedMethod = "card";
        session = await stripe.checkout.sessions.create({
          ...common,
          allowed_payment_method_types: ["card"],
          payment_intent_data: {
            metadata: { ...piMeta, method: "card", fallback: "card" },
          },
        });
      }
    }

    if (!session.url) {
      throw new ServiceUnavailableException(
        "Stripe n'a pas renvoyé d'URL Checkout",
      );
    }

    await this.prisma.samirPaymentIntent.create({
      data: {
        orderId,
        transactionId: session.id,
        kind: "stripe_entreprise_facture",
        amountFcfa,
        checkoutUrl: session.url,
        meta: {
          kind: "stripe_entreprise_facture",
          sessionId: session.id,
          factureId,
          currency,
          amountMajor,
          amountStripe: amount,
          method: usedMethod,
          paymentStatus: session.payment_status,
          status: session.status,
          ...(input.metadata ?? {}),
        } as Prisma.InputJsonValue,
      },
    });

    this.logger.log(
      `Stripe Checkout facture entreprise session=${session.id} facture=${factureId} method=${usedMethod} xof=${amountFcfa} → ${amount} ${currency}`,
    );

    return {
      sessionId: session.id,
      checkoutUrl: session.url,
      publishableKey: this.publishableKey,
      amountFcfa,
      amountMajor,
      currency,
      orderId,
      factureId,
    };
  }

  async retrieveCheckoutSession(sessionId: string) {
    return this.client().checkout.sessions.retrieve(sessionId.trim());
  }

  async retrievePaymentIntent(paymentIntentId: string) {
    return this.client().paymentIntents.retrieve(paymentIntentId.trim());
  }

  constructWebhookEvent(rawBody: Buffer, signature: string): Stripe.Event {
    const stripe = this.client();
    if (!this.webhookSecret) {
      throw new ServiceUnavailableException(
        "STRIPE_WEBHOOK_SECRET manquant pour vérifier les webhooks",
      );
    }
    return stripe.webhooks.constructEvent(
      rawBody,
      signature,
      this.webhookSecret,
    );
  }
}
