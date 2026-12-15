import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

export type SamirCallbackPayload = {
  orderId?: string;
  transactionId?: string;
  status?: string;
  amountFcfa?: number;
  message?: string;
};

export type SamirPaymentState = "paid" | "pending" | "failed";

export type SamirInitResult = {
  orderId: string;
  transactionId?: string;
  /** Identifiant renvoyé à l’app (id SamirPay s’il existe, sinon notre orderId). */
  publicToken: string;
  checkoutUrl?: string;
  message?: string;
};

export type SamirStatusResult = {
  state: SamirPaymentState;
  amountFcfa?: number;
  transactionId?: string;
  message?: string;
};

export type SamirCashOutResult = {
  outcome: "success" | "pending" | "failed";
  disburseToken: string;
  transactionId?: string;
  responseText?: string;
};

const PAID_STATES = new Set([
  "success",
  "successful",
  "succeeded",
  "completed",
  "complete",
  "paid",
  "approved",
  "ok",
  "done",
  "validated",
  "accepted",
]);
const PENDING_STATES = new Set([
  "pending",
  "processing",
  "in_progress",
  "inprogress",
  "initiated",
  "init",
  "waiting",
  "created",
  "ongoing",
]);
const FAILED_STATES = new Set([
  "failed",
  "failure",
  "error",
  "cancelled",
  "canceled",
  "rejected",
  "refused",
  "expired",
  "declined",
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function strVal(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "";
}

function asAmount(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v);
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/\s/g, "").replace(",", "."));
    if (Number.isFinite(n)) return Math.round(n);
  }
  return undefined;
}

type Collected = {
  urls: string[];
  ids: string[];
  statuses: string[];
  messages: string[];
  amounts: number[];
  successFlag?: boolean;
};

function collect(node: unknown, out: Collected, depth: number): void {
  if (depth > 5 || node == null) return;
  if (Array.isArray(node)) {
    for (const item of node.slice(0, 8)) collect(item, out, depth + 1);
    return;
  }
  if (!isRecord(node)) return;
  for (const [key, val] of Object.entries(node)) {
    const k = key.toLowerCase();
    if (typeof val === "boolean" && (k === "success" || k === "ok" || k === "paid")) {
      out.successFlag = val;
    }
    if (typeof val === "string" || typeof val === "number") {
      const s = strVal(val).trim();
      if (
        /url|link|checkout|redirect/.test(k) &&
        /^https?:\/\//i.test(s)
      ) {
        out.urls.push(s);
      } else if (
        /transaction|reference|paymentid|payment_id|orderid|order_id|^id$/.test(
          k,
        ) &&
        s.length > 0 &&
        s.length < 120
      ) {
        out.ids.push(s);
      } else if (/status|state|statut/.test(k) && s.length > 0 && s.length < 40) {
        out.statuses.push(s.toLowerCase());
      } else if (
        /message|description|error|response_text|msg/.test(k) &&
        s.length > 0
      ) {
        out.messages.push(s.slice(0, 300));
      } else if (/amount|montant|total/.test(k)) {
        const n = asAmount(val);
        if (n != null) out.amounts.push(n);
      }
    }
    if (isRecord(val) || Array.isArray(val)) collect(val, out, depth + 1);
  }
}

function parseBody(raw: unknown): Collected {
  const out: Collected = { urls: [], ids: [], statuses: [], messages: [], amounts: [] };
  collect(raw, out, 0);
  return out;
}

function classify(collected: Collected, httpOk: boolean): SamirPaymentState {
  const statuses = collected.statuses;
  if (statuses.some((s) => FAILED_STATES.has(s)) || collected.successFlag === false) {
    if (!statuses.some((s) => PAID_STATES.has(s)) && collected.successFlag !== true) {
      return "failed";
    }
  }
  if (collected.successFlag === true || statuses.some((s) => PAID_STATES.has(s))) {
    return "paid";
  }
  if (statuses.some((s) => PENDING_STATES.has(s))) return "pending";
  if (!httpOk) return "failed";
  return "pending";
}

@Injectable()
export class SamirPayService {
  private readonly logger = new Logger(SamirPayService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
  ) {}

  // Résolution paresseuse + require dynamique : évite le cycle ESM
  // SamirPay ↔ Prestations/Abonnements/Entreprises (token undefined au boot).
  private get prestations() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PrestationsService } = require("../prestations/prestations.service.js") as typeof import("../prestations/prestations.service.js");
    return this.moduleRef.get(PrestationsService, { strict: false });
  }

  private get abonnements() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AbonnementsService } = require("../abonnements/abonnements.service.js") as typeof import("../abonnements/abonnements.service.js");
    return this.moduleRef.get(AbonnementsService, { strict: false });
  }

  private get billing() {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { EntreprisesBillingService } = require("../entreprises/entreprises-billing.service.js") as typeof import("../entreprises/entreprises-billing.service.js");
    return this.moduleRef.get(EntreprisesBillingService, { strict: false });
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey() && this.secretKey());
  }

  private apiKey(): string {
    return process.env.SAMIRPAY_API_KEY?.trim() ?? "";
  }

  private secretKey(): string {
    return process.env.SAMIRPAY_SECRET_KEY?.trim() ?? "";
  }

  private baseUrl(): string {
    return (
      process.env.SAMIRPAY_API_BASE_URL?.trim() ||
      "https://sandbox.samirpay.com"
    ).replace(/\/$/, "");
  }

  private assertConfigured(): void {
    if (!this.apiKey() || !this.secretKey()) {
      throw new ServiceUnavailableException(
        "Paiement SamirPay non configuré sur le serveur",
      );
    }
  }

  publicApiBase(): string {
    const raw =
      process.env.SAMIRPAY_PUBLIC_API_URL?.trim() ||
      process.env.PUBLIC_API_URL?.trim() ||
      "";
    if (!raw) {
      throw new ServiceUnavailableException(
        "PUBLIC_API_URL requis pour les redirections / callbacks SamirPay",
      );
    }
    return raw.replace(/\/$/, "").replace(/^localhost/, "http://localhost");
  }

  /** Callback serveur (IPN) — à déclarer chez SamirPay. */
  callbackUrl(): string {
    const override = process.env.SAMIRPAY_CALLBACK_URL?.trim();
    if (override) return override;
    const secret = process.env.SAMIRPAY_CALLBACK_SECRET?.trim();
    const base = `${this.publicApiBase()}/webhooks/samirpay`;
    return secret ? `${base}/${encodeURIComponent(secret)}` : base;
  }

  /** Redirection navigateur après paiement réussi. */
  successRedirectUrl(orderId?: string): string {
    const override = process.env.SAMIRPAY_SUCCESS_URL?.trim();
    if (override) {
      if (!orderId) return override;
      const sep = override.includes("?") ? "&" : "?";
      return `${override}${sep}order=${encodeURIComponent(orderId)}`;
    }
    const q = orderId ? `?order=${encodeURIComponent(orderId)}` : "";
    return `${this.publicApiBase()}/samirpay/result/success${q}`;
  }

  /** Redirection navigateur après paiement échoué / annulé. */
  failedRedirectUrl(orderId?: string): string {
    const override = process.env.SAMIRPAY_FAILED_URL?.trim();
    if (override) {
      if (!orderId) return override;
      const sep = override.includes("?") ? "&" : "?";
      return `${override}${sep}order=${encodeURIComponent(orderId)}`;
    }
    const q = orderId ? `?order=${encodeURIComponent(orderId)}` : "";
    return `${this.publicApiBase()}/samirpay/result/failed${q}`;
  }

  renderResultHtml(ok: boolean, orderId: string): string {
    const title = ok ? "Paiement en cours de confirmation" : "Paiement échoué";
    const body = ok
      ? "Vous pouvez revenir dans l’application. La confirmation arrive sous peu."
      : "Le paiement n’a pas abouti. Réessayez depuis l’application.";
    const ref = String(orderId || "").replace(/[<>&"'`]/g, "");
    return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<style>body{font-family:system-ui;background:#F5F6FB;color:#020B51;padding:32px;text-align:center}</style>
</head><body>
<h1>${title}</h1>
<p>${body}</p>
<p style="color:#8B8EA3;font-size:13px">Réf. ${ref}</p>
</body></html>`;
  }

  private headers(): Record<string, string> {
    this.assertConfigured();
    return {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-API-KEY": this.apiKey(),
      "X-SECRET-KEY": this.secretKey(),
    };
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<{ httpOk: boolean; status: number; parsed: unknown; text: string }> {
    const url = `${this.baseUrl()}${path}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: this.headers(),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      this.logger.warn(`SamirPay ${method} ${path} réseau: ${String(e)}`);
      throw new ServiceUnavailableException("Réseau SamirPay indisponible");
    }
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      this.logger.warn(
        `SamirPay ${method} ${path} non-JSON HTTP ${res.status}: ${text.slice(0, 180)}`,
      );
      parsed = { message: text.slice(0, 300) };
    }
    return { httpOk: res.ok, status: res.status, parsed, text };
  }

  /**
   * Encaissement. POST /samirpays/api/tiers/initPayment
   * Corps documenté : `{ amount, orderId }` — on ajoute aussi callback + redirections
   * (champs optionnels souvent acceptés / ignorés côté SamirPay).
   */
  async initPayment(params: {
    amountFcfa: number;
    orderId: string;
  }): Promise<SamirInitResult> {
    const amount = Math.round(Number(params.amountFcfa));
    const orderId = params.orderId.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ServiceUnavailableException("Montant SamirPay invalide");
    }
    if (!orderId) {
      throw new ServiceUnavailableException("orderId SamirPay manquant");
    }
    const body: Record<string, unknown> = {
      amount: String(amount),
      orderId,
    };
    try {
      const callbackUrl = this.callbackUrl();
      const successUrl = this.successRedirectUrl(orderId);
      const failedUrl = this.failedRedirectUrl(orderId);
      // Alias courants pour callback serveur + redirections navigateur
      Object.assign(body, {
        callbackUrl,
        webhookUrl: callbackUrl,
        notifyUrl: callbackUrl,
        successUrl,
        urlSuccess: successUrl,
        returnUrl: successUrl,
        failedUrl,
        urlFailed: failedUrl,
        cancelUrl: failedUrl,
      });
    } catch (e) {
      this.logger.warn(
        `SamirPay initPayment sans URLs callback/redirect: ${String(e)}`,
      );
    }
    this.logger.log(
      `SamirPay initPayment → amount=${String(amount)} orderId=${orderId.slice(0, 24)}`,
    );
    const res = await this.request(
      "POST",
      "/samirpays/api/tiers/initPayment",
      body,
    );
    const collected = parseBody(res.parsed);
    const state = classify(collected, res.httpOk);
    if (!res.httpOk || state === "failed") {
      const raw = collected.messages[0] || "";
      const looksHtml = /<\s*html|bad gateway|502/i.test(raw) || res.status === 502;
      const msg = looksHtml
        ? "SamirPay est temporairement indisponible (502). Réessayez plus tard ou payez par virement bancaire."
        : raw || `Initiation SamirPay refusée (HTTP ${String(res.status)})`;
      this.logger.warn(`SamirPay initPayment KO: ${msg.slice(0, 200)}`);
      throw new ServiceUnavailableException(msg);
    }
    const transactionId = collected.ids.find((id) => id !== orderId);
    const checkoutUrl = collected.urls[0];
    const publicToken = (transactionId || orderId).trim();
    this.logger.log(
      `SamirPay initPayment ← token=${publicToken.slice(0, 8)}… url=${checkoutUrl ? "yes" : "no"}`,
    );
    return {
      orderId,
      transactionId,
      publicToken,
      checkoutUrl,
      message: collected.messages[0],
    };
  }

  /** GET /samirpays/api/tiers/payments/{id}/status */
  async getPaymentStatus(transactionOrOrderId: string): Promise<SamirStatusResult> {
    const id = transactionOrOrderId.trim();
    if (!id) return { state: "failed", message: "Identifiant de transaction manquant" };
    const res = await this.request(
      "GET",
      `/samirpays/api/tiers/payments/${encodeURIComponent(id)}/status`,
    );
    const collected = parseBody(res.parsed);
    if (res.status === 404) {
      return { state: "pending", message: collected.messages[0] };
    }
    const state = classify(collected, res.httpOk);
    return {
      state,
      amountFcfa: collected.amounts[0],
      transactionId: collected.ids.find((x) => x !== id),
      message: collected.messages[0],
    };
  }

  /**
   * Versement. POST /samirpays/api/tiers/payments/send
   * Corps documenté : `{ phoneNumber, operatorName, amount }`.
   */
  async cashOut(params: {
    phoneNumber: string;
    operatorName: string;
    amountFcfa: number;
    reference: string;
  }): Promise<SamirCashOutResult> {
    const amount = Math.round(Number(params.amountFcfa));
    const phoneNumber = params.phoneNumber.trim();
    const operatorName = params.operatorName.trim();
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ServiceUnavailableException("Montant de versement invalide");
    }
    this.logger.log(
      `SamirPay cashout → amount=${String(amount)} operator=${operatorName} ref=${params.reference.slice(0, 24)}`,
    );
    const res = await this.request("POST", "/samirpays/api/tiers/payments/send", {
      phoneNumber,
      operatorName,
      amount: String(amount),
    });
    const collected = parseBody(res.parsed);
    let state = classify(collected, res.httpOk);
    if (
      res.httpOk &&
      state === "pending" &&
      collected.statuses.length === 0 &&
      collected.successFlag == null
    ) {
      state = "paid";
    }
    const transactionId = collected.ids[0];
    if (state === "pending" && transactionId) {
      const follow = await this.getPaymentStatus(transactionId);
      if (follow.state === "paid") state = "paid";
      else if (follow.state === "failed") state = "failed";
    }
    const message = collected.messages[0];
    if (!res.httpOk && state !== "paid") {
      throw new ServiceUnavailableException(
        message || `Versement SamirPay refusé (HTTP ${String(res.status)})`,
      );
    }
    const outcome: SamirCashOutResult["outcome"] =
      state === "paid" ? "success" : state === "failed" ? "failed" : "pending";
    this.logger.log(
      `SamirPay cashout ← outcome=${outcome} tx=${transactionId ? `${transactionId.slice(0, 6)}…` : "none"}`,
    );
    return {
      outcome,
      disburseToken: transactionId || params.reference,
      transactionId,
      responseText: message,
    };
  }

  async saveIntent(input: {
    orderId: string;
    transactionId?: string;
    kind: "prestation" | "abonnement" | "facture_entreprise";
    amountFcfa: number;
    checkoutUrl?: string;
    meta: Record<string, unknown>;
  }) {
    const transactionId = input.transactionId?.trim() || null;
    let callbackUrl = "";
    let successUrl = "";
    let failedUrl = "";
    try {
      callbackUrl = this.callbackUrl();
      successUrl = this.successRedirectUrl(input.orderId);
      failedUrl = this.failedRedirectUrl(input.orderId);
    } catch {
      // PUBLIC_API_URL manquant : l’intent est quand même enregistré.
    }
    return this.prisma.samirPaymentIntent.create({
      data: {
        orderId: input.orderId,
        transactionId,
        kind: input.kind,
        amountFcfa: input.amountFcfa,
        checkoutUrl: input.checkoutUrl ?? null,
        meta: {
          ...input.meta,
          provider: input.meta.provider ?? "samirpay",
          status: input.meta.status ?? "pending",
          callbackUrl: callbackUrl || undefined,
          successUrl: successUrl || undefined,
          failedUrl: failedUrl || undefined,
        } as Prisma.InputJsonValue,
      },
    });
  }

  async findIntent(token: string) {
    const t = token.trim();
    if (!t) return null;
    return this.prisma.samirPaymentIntent.findFirst({
      where: { OR: [{ orderId: t }, { transactionId: t }] },
    });
  }

  parseCallback(
    query: Record<string, unknown>,
    body: unknown,
  ): SamirCallbackPayload {
    const fromBody =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const src = { ...fromBody, ...query };
    const collected = parseBody(src);
    const orderId =
      strVal(src.orderId) ||
      strVal(src.order_id) ||
      strVal(src.commandNumber) ||
      strVal(src.reference) ||
      collected.ids[0] ||
      "";
    const transactionId =
      strVal(src.transactionId) ||
      strVal(src.transaction_id) ||
      strVal(src.paymentId) ||
      strVal(src.payment_id) ||
      collected.ids.find((id) => id !== orderId) ||
      "";
    const status =
      strVal(src.status) ||
      strVal(src.state) ||
      strVal(src.statut) ||
      collected.statuses[0] ||
      "";
    return {
      orderId: orderId || undefined,
      transactionId: transactionId || undefined,
      status: status || undefined,
      amountFcfa: asAmount(src.amount) ?? asAmount(src.paidAmount) ?? collected.amounts[0],
      message: collected.messages[0],
    };
  }

  async handleCallback(payload: SamirCallbackPayload) {
    const orderKey = (payload.orderId || payload.transactionId || "").trim();
    if (!orderKey) {
      throw new BadRequestException("orderId manquant");
    }
    const intent = await this.findIntent(orderKey);
    if (!intent) {
      this.logger.warn(`SamirPay callback order inconnu: ${orderKey}`);
      throw new BadRequestException("commande inconnue");
    }

    const meta =
      intent.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? { ...(intent.meta as Record<string, unknown>) }
        : {};

    if (meta.status === "paid" || meta.settledAt) {
      return { ok: true, already: true, orderId: intent.orderId };
    }

    const statusId = intent.transactionId || intent.orderId;
    const remote = await this.getPaymentStatus(statusId);
    const payloadState = payload.status
      ? classify(
          {
            urls: [],
            ids: [],
            statuses: [payload.status.toLowerCase()],
            messages: [],
            amounts: [],
          },
          true,
        )
      : null;

    let state: SamirPaymentState = remote.state;
    if (state === "pending" && payloadState === "paid") state = "paid";
    if (state === "pending" && payloadState === "failed") state = "failed";

    if (state === "failed") {
      meta.status = "failed";
      meta.samirState = remote.state;
      meta.lastCallbackAt = new Date().toISOString();
      await this.prisma.samirPaymentIntent.update({
        where: { id: intent.id },
        data: {
          meta: meta as Prisma.InputJsonValue,
          transactionId: payload.transactionId || intent.transactionId,
        },
      });
      return { ok: false, orderId: intent.orderId, status: state };
    }

    if (state !== "paid") {
      meta.samirState = remote.state;
      meta.lastCallbackAt = new Date().toISOString();
      await this.prisma.samirPaymentIntent.update({
        where: { id: intent.id },
        data: { meta: meta as Prisma.InputJsonValue },
      });
      return { ok: true, pending: true, orderId: intent.orderId, status: state };
    }

    const paidAmount = remote.amountFcfa ?? payload.amountFcfa ?? intent.amountFcfa;
    if (Math.abs(Number(paidAmount) - intent.amountFcfa) > 1) {
      this.logger.warn(
        `SamirPay amount mismatch order=${intent.orderId} paid=${paidAmount} expected=${intent.amountFcfa}`,
      );
      throw new BadRequestException("montant incohérent");
    }

    meta.status = "paid";
    meta.samirState = "paid";
    meta.paidAt = new Date().toISOString();
    meta.lastCallbackAt = new Date().toISOString();

    await this.prisma.samirPaymentIntent.update({
      where: { id: intent.id },
      data: {
        meta: meta as Prisma.InputJsonValue,
        transactionId:
          payload.transactionId || remote.transactionId || intent.transactionId,
      },
    });

    if (intent.kind === "prestation") {
      const particulierUserId =
        strVal(meta.particulierUserId) ||
        (await this.resolveParticulierUserId(strVal(meta.particulierId)));
      if (particulierUserId && strVal(meta.prestationId)) {
        const catalog = Number(meta.catalogGrossFcfa ?? intent.amountFcfa);
        await this.prestations.settlePrestationFromSamirpay(
          particulierUserId,
          strVal(meta.prestationId),
          Number.isFinite(catalog) && catalog > 0 ? catalog : intent.amountFcfa,
          intent.orderId,
        );
      } else {
        this.logger.warn(`SamirPay prestation meta incomplete order=${intent.orderId}`);
      }
    } else if (intent.kind === "abonnement") {
      const offreId = strVal(meta.offreId);
      const prestataireId = strVal(meta.prestataireId);
      const userId = strVal(meta.userId);
      if (offreId && prestataireId && userId) {
        await this.abonnements.finalizeFromTouchpay({
          offreId,
          prestataireId,
          userId,
          paidAmount: intent.amountFcfa,
          invoiceToken: intent.orderId,
        });
      }
    } else if (intent.kind === "facture_entreprise") {
      const entrepriseId = strVal(meta.entrepriseId);
      const factureRef = strVal(meta.factureRef ?? meta.factureId);
      if (entrepriseId && factureRef) {
        await this.billing.markFacturePaid(
          entrepriseId,
          factureRef,
          intent.amountFcfa,
          {
            method: `${strVal(meta.method) || "SamirPay"} (SamirPay)`,
            reference: intent.orderId,
          },
        );
        meta.settledAt = new Date().toISOString();
        await this.prisma.samirPaymentIntent.update({
          where: { id: intent.id },
          data: { meta: meta as Prisma.InputJsonValue },
        });
      }
    }

    return { ok: true, orderId: intent.orderId };
  }

  private async resolveParticulierUserId(particulierId: string) {
    if (!particulierId) return "";
    const row = await this.prisma.particulier.findUnique({
      where: { id: particulierId },
      select: { userId: true },
    });
    return row?.userId ?? "";
  }
}
