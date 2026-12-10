import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { PrestationsService } from "../prestations/prestations.service.js";
import { AbonnementsService } from "../abonnements/abonnements.service.js";

export type TouchpayCheckoutParams = {
  orderNumber: string;
  agencyCode: string;
  secureCode: string;
  domainName: string;
  urlSuccess: string;
  urlFailed: string;
  amount: number;
  city?: string;
  email?: string;
  clientFirstName?: string;
  clientLastName?: string;
  clientPhone?: string;
  scriptUrl: string;
};

export type TouchpayCallbackPayload = {
  paymentMode?: string;
  paidSum?: number;
  paidAmount?: number;
  paymentToken?: string;
  paymentStatus?: string | number;
  commandNumber?: string;
  paymentValidationDate?: string;
};

@Injectable()
export class TouchpayService {
  private readonly logger = new Logger(TouchpayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
  ) {}

  // Résolution paresseuse : évite le cycle de modules Touchpay ↔ Prestations/Abonnements.
  private get prestations(): PrestationsService {
    return this.moduleRef.get(PrestationsService, { strict: false });
  }

  private get abonnements(): AbonnementsService {
    return this.moduleRef.get(AbonnementsService, { strict: false });
  }

  isConfigured(): boolean {
    return Boolean(
      process.env.TOUCHPAY_AGENCY_CODE?.trim() &&
        process.env.TOUCHPAY_SECURE_CODE?.trim() &&
        process.env.TOUCHPAY_DOMAIN_NAME?.trim(),
    );
  }

  assertConfigured() {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement TouchPay non configuré (TOUCHPAY_AGENCY_CODE / SECURE_CODE / DOMAIN_NAME).",
      );
    }
  }

  scriptUrl(): string {
    return (
      process.env.TOUCHPAY_SCRIPT_URL?.trim() ||
      "https://dev-touch.gutouch.com/touchpay/script/dev_touchpay-0.0.1.js"
    );
  }

  publicApiBase(): string {
    const raw =
      process.env.TOUCHPAY_PUBLIC_API_URL?.trim() ||
      process.env.PUBLIC_API_URL?.trim() ||
      "";
    if (!raw) {
      throw new ServiceUnavailableException(
        "PUBLIC_API_URL requis pour les redirections / callbacks TouchPay",
      );
    }
    return raw.replace(/\/$/, "").replace(/^localhost/, "http://localhost");
  }

  siteBase(): string {
    return (
      process.env.PUBLIC_SITE_URL?.trim().replace(/\/$/, "") ||
      this.publicApiBase()
    );
  }

  callbackUrl(): string {
    return (
      process.env.TOUCHPAY_CALLBACK_URL?.trim() ||
      `${this.publicApiBase()}/webhooks/touchpay`
    );
  }

  checkoutPageUrl(orderId: string): string {
    return `${this.publicApiBase()}/touchpay/checkout/${encodeURIComponent(orderId)}`;
  }

  async saveIntent(input: {
    orderId: string;
    kind: string;
    amountFcfa: number;
    meta: Record<string, unknown>;
    customer?: {
      city?: string;
      email?: string;
      firstName?: string;
      lastName?: string;
      phone?: string;
    };
  }) {
    this.assertConfigured();
    const checkoutUrl = this.checkoutPageUrl(input.orderId);
    return this.prisma.samirPaymentIntent.create({
      data: {
        orderId: input.orderId,
        kind: input.kind,
        amountFcfa: input.amountFcfa,
        checkoutUrl,
        meta: {
          ...input.meta,
          provider: "touchpay",
          status: "pending",
          customer: input.customer ?? {},
          callbackUrl: this.callbackUrl(),
        } as Prisma.InputJsonValue,
      },
    });
  }

  async findIntent(orderIdOrToken: string) {
    const key = orderIdOrToken.trim();
    if (!key) return null;
    return this.prisma.samirPaymentIntent.findFirst({
      where: {
        OR: [{ orderId: key }, { transactionId: key }],
      },
    });
  }

  async buildCheckoutParams(orderId: string): Promise<TouchpayCheckoutParams> {
    this.assertConfigured();
    const intent = await this.findIntent(orderId);
    if (!intent) {
      throw new BadRequestException("Commande TouchPay introuvable");
    }
    const meta =
      intent.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : {};
    const customer =
      meta.customer && typeof meta.customer === "object" && !Array.isArray(meta.customer)
        ? (meta.customer as Record<string, unknown>)
        : {};

    const api = this.publicApiBase();
    return {
      orderNumber: intent.orderId,
      agencyCode: process.env.TOUCHPAY_AGENCY_CODE!.trim(),
      secureCode: process.env.TOUCHPAY_SECURE_CODE!.trim(),
      domainName: process.env.TOUCHPAY_DOMAIN_NAME!.trim(),
      urlSuccess: `${api}/touchpay/result/success?order=${encodeURIComponent(intent.orderId)}`,
      urlFailed: `${api}/touchpay/result/failed?order=${encodeURIComponent(intent.orderId)}`,
      amount: intent.amountFcfa,
      city: str(customer.city) || undefined,
      email: str(customer.email) || undefined,
      clientFirstName: str(customer.firstName) || undefined,
      clientLastName: str(customer.lastName) || undefined,
      clientPhone: str(customer.phone) || undefined,
      scriptUrl: this.scriptUrl(),
    };
  }

  renderCheckoutHtml(params: TouchpayCheckoutParams): string {
    const esc = (v: string) =>
      v.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/"/g, "&quot;");
    const phoneArg = params.clientPhone ? `, '${esc(params.clientPhone)}'` : "";
    return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Paiement Mille Services</title>
  <style>
    body{font-family:system-ui,sans-serif;background:#F5F6FB;color:#020B51;margin:0;padding:24px;text-align:center}
    .card{max-width:420px;margin:40px auto;background:#fff;border-radius:20px;padding:24px}
    button{background:#020B51;color:#fff;border:0;border-radius:999px;padding:14px 22px;font-weight:700;width:100%;cursor:pointer}
    .muted{color:#8B8EA3;font-size:14px;margin-top:12px}
  </style>
  <script src="${esc(params.scriptUrl)}" type="text/javascript"></script>
  <script type="text/javascript">
    function calltouchpay(){
      SendPaymentInfos(
        '${esc(params.orderNumber)}',
        '${esc(params.agencyCode)}',
        '${esc(params.secureCode)}',
        '${esc(params.domainName)}',
        '${esc(params.urlSuccess)}',
        '${esc(params.urlFailed)}',
        ${Number(params.amount)},
        '${esc(params.city || "")}',
        '${esc(params.email || "")}',
        '${esc(params.clientFirstName || "")}',
        '${esc(params.clientLastName || "")}'${phoneArg}
      );
    }
    window.addEventListener('load', function(){ setTimeout(calltouchpay, 400); });
  </script>
</head>
<body>
  <div class="card">
    <h1>Paiement sécurisé</h1>
    <p>Montant : <strong>${Number(params.amount).toLocaleString("fr-FR")} FCFA</strong></p>
    <p class="muted">Commande ${esc(params.orderNumber)}</p>
    <button type="button" onclick="calltouchpay()">Continuer le paiement</button>
    <p class="muted">Wave, Orange Money, Free Money et carte selon votre compte TouchPay.</p>
  </div>
</body>
</html>`;
  }

  renderResultHtml(ok: boolean, orderId: string): string {
    const title = ok ? "Paiement en cours de confirmation" : "Paiement échoué";
    const body = ok
      ? "Vous pouvez revenir dans l’application. La confirmation arrive sous peu."
      : "Le paiement n’a pas abouti. Réessayez depuis l’application.";
    return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<style>body{font-family:system-ui;background:#F5F6FB;color:#020B51;padding:32px;text-align:center}</style>
</head><body>
<h1>${title}</h1>
<p>${body}</p>
<p style="color:#8B8EA3;font-size:13px">Réf. ${orderId}</p>
</body></html>`;
  }

  parseCallback(
    query: Record<string, unknown>,
    body: unknown,
  ): TouchpayCallbackPayload {
    const fromBody =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    // Doc : params souvent en query ; body JSON possible.
    const src = { ...fromBody, ...query };
    return {
      paymentMode: str(src.payment_mode ?? src.paymentMode),
      paidSum: num(src.paid_sum ?? src.paidSum),
      paidAmount: num(src.paid_amount ?? src.Paid_amount ?? src.paidAmount),
      paymentToken: str(src.payment_token ?? src.paymentToken),
      paymentStatus: (src.payment_status ??
        src.Payment_status ??
        src.paymentStatus) as string | number | undefined,
      commandNumber: str(
        src.command_number ?? src.Command_number ?? src.commandNumber,
      ),
      paymentValidationDate: str(
        src.payment_validation_date ?? src.Payment_validation_date,
      ),
    };
  }

  async handleCallback(payload: TouchpayCallbackPayload) {
    const orderId = payload.commandNumber?.trim();
    if (!orderId) {
      throw new BadRequestException("command_number manquant");
    }
    const status = String(payload.paymentStatus ?? "").trim();
    const intent = await this.findIntent(orderId);
    if (!intent) {
      this.logger.warn(`TouchPay callback order inconnu: ${orderId}`);
      throw new BadRequestException("commande inconnue");
    }

    const meta =
      intent.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? { ...(intent.meta as Record<string, unknown>) }
        : {};

    if (meta.status === "paid") {
      return { ok: true, already: true, orderId };
    }

    if (status !== "200") {
      meta.status = "failed";
      meta.touchpayStatus = status;
      meta.touchpayToken = payload.paymentToken ?? null;
      await this.prisma.samirPaymentIntent.update({
        where: { id: intent.id },
        data: {
          meta: meta as Prisma.InputJsonValue,
          transactionId: payload.paymentToken || intent.transactionId,
        },
      });
      return { ok: false, orderId, status };
    }

    const paidAmount = payload.paidAmount ?? payload.paidSum ?? intent.amountFcfa;
    if (Math.abs(Number(paidAmount) - intent.amountFcfa) > 1) {
      this.logger.warn(
        `TouchPay amount mismatch order=${orderId} paid=${paidAmount} expected=${intent.amountFcfa}`,
      );
      throw new BadRequestException("montant incohérent");
    }

    meta.status = "paid";
    meta.touchpayStatus = status;
    meta.touchpayToken = payload.paymentToken ?? null;
    meta.paymentMode = payload.paymentMode ?? null;
    meta.paidAt = new Date().toISOString();

    await this.prisma.samirPaymentIntent.update({
      where: { id: intent.id },
      data: {
        meta: meta as Prisma.InputJsonValue,
        transactionId: payload.paymentToken || intent.transactionId,
      },
    });

    if (intent.kind === "prestation") {
      const particulierUserId =
        str(meta.particulierUserId) ||
        (await this.resolveParticulierUserId(str(meta.particulierId)));
      if (particulierUserId && str(meta.prestationId)) {
        const catalog = Number(meta.catalogGrossFcfa ?? intent.amountFcfa);
        await this.prestations.settlePrestationFromTouchpay(
          particulierUserId,
          str(meta.prestationId),
          Number.isFinite(catalog) && catalog > 0 ? catalog : intent.amountFcfa,
          intent.orderId,
        );
      } else {
        this.logger.warn(`TouchPay prestation meta incomplete order=${orderId}`);
      }
    } else if (intent.kind === "abonnement") {
      const offreId = str(meta.offreId);
      const prestataireId = str(meta.prestataireId);
      const userId = str(meta.userId);
      if (offreId && prestataireId && userId) {
        await this.abonnements.finalizeFromTouchpay({
          offreId,
          prestataireId,
          userId,
          paidAmount: intent.amountFcfa,
          invoiceToken: intent.orderId,
        });
      }
    } else if (intent.kind === "withdrawal_cashin") {
      this.logger.log(`TouchPay cashin callback ok order=${orderId}`);
    }

    return { ok: true, orderId };
  }

  private async resolveParticulierUserId(particulierId: string) {
    if (!particulierId) return "";
    const row = await this.prisma.particulier.findUnique({
      where: { id: particulierId },
      select: { userId: true },
    });
    return row?.userId ?? "";
  }

  /** Cashin API (retraits) — doc InTouch distribution. */
  async cashIn(input: {
    partnerTransactionId: string;
    recipientPhone: string;
    amountFcfa: number;
    serviceId?: string;
  }): Promise<{
    outcome: "success" | "pending" | "failed";
    transactionId?: string;
    message?: string;
  }> {
    const agency = process.env.TOUCHPAY_AGENCY_CODE?.trim();
    const login = process.env.TOUCHPAY_API_LOGIN?.trim();
    const password = process.env.TOUCHPAY_API_PASSWORD?.trim();
    const partnerId = process.env.TOUCHPAY_PARTNER_ID?.trim();
    const basicUser = process.env.TOUCHPAY_BASIC_USER?.trim() || login;
    const basicPass = process.env.TOUCHPAY_BASIC_PASSWORD?.trim() || password;
    if (!agency || !login || !password || !partnerId || !basicUser || !basicPass) {
      throw new ServiceUnavailableException(
        "Cashin TouchPay non configuré (API_LOGIN / API_PASSWORD / PARTNER_ID / BASIC_*).",
      );
    }
    const base =
      process.env.TOUCHPAY_CASHIN_BASE_URL?.trim() ||
      "https://apidist.gutouch.net/apidist/sec";
    const serviceId =
      input.serviceId?.trim() ||
      process.env.TOUCHPAY_CASHIN_SERVICE_ID?.trim() ||
      "SN_Payment_OrangeMoney";
    const url = `${base.replace(/\/$/, "")}/${agency}/cashin`;
    const auth = Buffer.from(`${basicUser}:${basicPass}`).toString("base64");
    const body = {
      service_id: serviceId,
      recipient_phone_number: input.recipientPhone.replace(/\D/g, ""),
      amount: input.amountFcfa,
      partner_id: partnerId,
      partner_transaction_id: input.partnerTransactionId,
      login_api: login,
      password_api: password,
      call_back_url: this.callbackUrl(),
    };
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { message: text };
    }
    const status = String(json.status ?? json.Status ?? "").toUpperCase();
    if (status.includes("SUCCESS")) {
      return {
        outcome: "success",
        transactionId: str(json.transaction_id ?? json.partner_transaction_id),
        message: str(json.message),
      };
    }
    if (status.includes("PENDING")) {
      return {
        outcome: "pending",
        transactionId: str(json.transaction_id ?? json.partner_transaction_id),
        message: str(json.message),
      };
    }
    this.logger.warn(`TouchPay cashin failed HTTP ${res.status}: ${text.slice(0, 300)}`);
    return {
      outcome: "failed",
      message: str(json.message) || `HTTP ${res.status}`,
    };
  }
}

function str(v: unknown): string {
  if (v == null) return "";
  return String(v).trim();
}

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}
