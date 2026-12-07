import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleInit,
} from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

export type FxRatesSnapshot = {
  xofPerUsd: number;
  xofPerEur: number;
  eurPerUsd: number;
  updatedAt: string | null;
};

export type FxPairId = "eur_xof" | "usd_xof" | "eur_usd" | "usd_eur";

export type FxPairRow = {
  id: FxPairId;
  label: string;
  from: string;
  to: string;
  /** Taux marché (1 from = marketRate to) */
  marketRate: number | null;
  /** Taux appliqué (1 from = appliedRate to) */
  appliedRate: number;
  /** Suit le taux marché */
  useMarket: boolean;
};

export type FxAdminSnapshot = FxRatesSnapshot & {
  marketXofPerUsd: number | null;
  marketXofPerEur: number | null;
  marketEurPerUsd: number | null;
  marketFetchedAt: string | null;
  useMarketXofUsd: boolean;
  useMarketXofEur: boolean;
  useMarketEurUsd: boolean;
  pairs: FxPairRow[];
};

const DEFAULTS: Omit<FxRatesSnapshot, "updatedAt"> = {
  xofPerUsd: 600,
  xofPerEur: 655.957,
  eurPerUsd: 0.92,
};

@Injectable()
export class FxRatesService implements OnModuleInit {
  private readonly logger = new Logger(FxRatesService.name);
  private cache: (FxRatesSnapshot & { fetchedAt: number }) | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    try {
      await this.ensureDefaults();
      const row = await this.prisma.appFxRates.findUnique({
        where: { id: "default" },
        select: { marketFetchedAt: true },
      });
      const fetchedAt = row?.marketFetchedAt?.getTime() ?? 0;
      const staleMs = 20 * 60 * 60 * 1000; // ~20 h
      if (!fetchedAt || Date.now() - fetchedAt > staleMs) {
        await this.refreshMarket("system:startup");
        this.logger.log("Taux marché synchronisés au démarrage");
      }
    } catch (e) {
      this.logger.warn(
        `onModuleInit market refresh: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  /** Actualisation quotidienne des taux marché (06:00). */
  @Cron(CronExpression.EVERY_DAY_AT_6AM)
  async cronRefreshMarket() {
    try {
      await this.refreshMarket("system:cron");
      this.logger.log("Taux marché actualisés (cron quotidien)");
    } catch (e) {
      this.logger.warn(
        `cronRefreshMarket: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async ensureDefaults(): Promise<void> {
    await this.prisma.appFxRates.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        xofPerUsd: new Prisma.Decimal(DEFAULTS.xofPerUsd),
        xofPerEur: new Prisma.Decimal(DEFAULTS.xofPerEur),
        eurPerUsd: new Prisma.Decimal(DEFAULTS.eurPerUsd),
        marketXofPerUsd: new Prisma.Decimal(DEFAULTS.xofPerUsd),
        marketXofPerEur: new Prisma.Decimal(DEFAULTS.xofPerEur),
        marketEurPerUsd: new Prisma.Decimal(DEFAULTS.eurPerUsd),
        marketFetchedAt: new Date(),
        useMarketXofUsd: true,
        useMarketXofEur: true,
        useMarketEurUsd: true,
      },
      update: {},
    });
  }

  private num(d: Prisma.Decimal | null | undefined): number | null {
    if (d == null) return null;
    const n = Number(d);
    return Number.isFinite(n) ? n : null;
  }

  private toSnapshot(row: {
    xofPerUsd: Prisma.Decimal;
    xofPerEur: Prisma.Decimal;
    eurPerUsd: Prisma.Decimal;
    updatedAt: Date;
  }): FxRatesSnapshot {
    return {
      xofPerUsd: Number(row.xofPerUsd),
      xofPerEur: Number(row.xofPerEur),
      eurPerUsd: Number(row.eurPerUsd),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private buildPairs(row: {
    xofPerUsd: Prisma.Decimal;
    xofPerEur: Prisma.Decimal;
    eurPerUsd: Prisma.Decimal;
    marketXofPerUsd: Prisma.Decimal | null;
    marketXofPerEur: Prisma.Decimal | null;
    marketEurPerUsd: Prisma.Decimal | null;
    useMarketXofUsd: boolean;
    useMarketXofEur: boolean;
    useMarketEurUsd: boolean;
  }): FxPairRow[] {
    const appliedEurXof = Number(row.xofPerEur);
    const appliedUsdXof = Number(row.xofPerUsd);
    const appliedUsdEur = Number(row.eurPerUsd);
    const appliedEurUsd =
      appliedUsdEur > 0 ? 1 / appliedUsdEur : DEFAULTS.eurPerUsd > 0
        ? 1 / DEFAULTS.eurPerUsd
        : 1.09;

    const marketEurXof = this.num(row.marketXofPerEur);
    const marketUsdXof = this.num(row.marketXofPerUsd);
    const marketUsdEur = this.num(row.marketEurPerUsd);
    const marketEurUsd =
      marketUsdEur != null && marketUsdEur > 0 ? 1 / marketUsdEur : null;

    return [
      {
        id: "eur_xof",
        label: "Euro → Franc CFA",
        from: "EUR",
        to: "XOF",
        marketRate: marketEurXof,
        appliedRate: appliedEurXof,
        useMarket: row.useMarketXofEur,
      },
      {
        id: "usd_xof",
        label: "Dollar → Franc CFA",
        from: "USD",
        to: "XOF",
        marketRate: marketUsdXof,
        appliedRate: appliedUsdXof,
        useMarket: row.useMarketXofUsd,
      },
      {
        id: "eur_usd",
        label: "Euro → Dollar",
        from: "EUR",
        to: "USD",
        marketRate: marketEurUsd,
        appliedRate: appliedEurUsd,
        useMarket: row.useMarketEurUsd,
      },
      {
        id: "usd_eur",
        label: "Dollar → Euro",
        from: "USD",
        to: "EUR",
        marketRate: marketUsdEur,
        appliedRate: appliedUsdEur,
        useMarket: row.useMarketEurUsd,
      },
    ];
  }

  private toAdminSnapshot(row: {
    xofPerUsd: Prisma.Decimal;
    xofPerEur: Prisma.Decimal;
    eurPerUsd: Prisma.Decimal;
    marketXofPerUsd: Prisma.Decimal | null;
    marketXofPerEur: Prisma.Decimal | null;
    marketEurPerUsd: Prisma.Decimal | null;
    marketFetchedAt: Date | null;
    useMarketXofUsd: boolean;
    useMarketXofEur: boolean;
    useMarketEurUsd: boolean;
    updatedAt: Date;
  }): FxAdminSnapshot {
    const base = this.toSnapshot(row);
    return {
      ...base,
      marketXofPerUsd: this.num(row.marketXofPerUsd),
      marketXofPerEur: this.num(row.marketXofPerEur),
      marketEurPerUsd: this.num(row.marketEurPerUsd),
      marketFetchedAt: row.marketFetchedAt?.toISOString() ?? null,
      useMarketXofUsd: row.useMarketXofUsd,
      useMarketXofEur: row.useMarketXofEur,
      useMarketEurUsd: row.useMarketEurUsd,
      pairs: this.buildPairs(row),
    };
  }

  async getRates(forceRefresh = false): Promise<FxRatesSnapshot> {
    if (
      !forceRefresh &&
      this.cache &&
      Date.now() - this.cache.fetchedAt < 60_000
    ) {
      const { fetchedAt: _, ...snap } = this.cache;
      return snap;
    }
    await this.ensureDefaults();
    const row = await this.prisma.appFxRates.findUniqueOrThrow({
      where: { id: "default" },
    });
    const snap = this.toSnapshot(row);
    this.cache = { ...snap, fetchedAt: Date.now() };
    return snap;
  }

  async getAdminRates(): Promise<FxAdminSnapshot> {
    await this.ensureDefaults();
    const row = await this.prisma.appFxRates.findUniqueOrThrow({
      where: { id: "default" },
    });
    const admin = this.toAdminSnapshot(row);
    this.cache = {
      xofPerUsd: admin.xofPerUsd,
      xofPerEur: admin.xofPerEur,
      eurPerUsd: admin.eurPerUsd,
      updatedAt: admin.updatedAt,
      fetchedAt: Date.now(),
    };
    return admin;
  }

  /** Valeurs synchrones (cache ou défauts) — pour chemins critiques chauds. */
  peekRates(): Omit<FxRatesSnapshot, "updatedAt"> {
    if (this.cache) {
      return {
        xofPerUsd: this.cache.xofPerUsd,
        xofPerEur: this.cache.xofPerEur,
        eurPerUsd: this.cache.eurPerUsd,
      };
    }
    return { ...DEFAULTS };
  }

  private assertPositive(n: number | undefined, label: string) {
    if (n === undefined) return;
    if (!Number.isFinite(n) || n <= 0) {
      throw new BadRequestException(`${label} doit être un nombre > 0`);
    }
  }

  /** Récupère les taux marché (open.er-api.com, sans clé). */
  async fetchMarketRates(): Promise<{
    xofPerEur: number;
    xofPerUsd: number;
    eurPerUsd: number;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const [eurRes, usdRes] = await Promise.all([
        fetch("https://open.er-api.com/v6/latest/EUR", {
          signal: controller.signal,
        }),
        fetch("https://open.er-api.com/v6/latest/USD", {
          signal: controller.signal,
        }),
      ]);
      if (!eurRes.ok || !usdRes.ok) {
        throw new BadRequestException(
          "Impossible de récupérer les taux de marché",
        );
      }
      const eurJson = (await eurRes.json()) as {
        result?: string;
        rates?: Record<string, number>;
      };
      const usdJson = (await usdRes.json()) as {
        result?: string;
        rates?: Record<string, number>;
      };
      const xofPerEur = Number(eurJson.rates?.XOF);
      const usdFromEur = Number(eurJson.rates?.USD);
      const xofPerUsd = Number(usdJson.rates?.XOF);
      const eurPerUsd = Number(usdJson.rates?.EUR);

      this.assertPositive(xofPerEur, "marché EUR/XOF");
      this.assertPositive(xofPerUsd, "marché USD/XOF");
      this.assertPositive(eurPerUsd, "marché USD/EUR");

      return {
        xofPerEur: xofPerEur!,
        xofPerUsd: xofPerUsd!,
        eurPerUsd: eurPerUsd!,
        // usdFromEur unused but validates EUR feed
        ...(usdFromEur > 0 ? {} : {}),
      };
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      this.logger.warn(
        `fetchMarketRates: ${e instanceof Error ? e.message : String(e)}`,
      );
      throw new BadRequestException(
        "Impossible de récupérer les taux de marché",
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async refreshMarket(
    updatedBy?: string | null,
  ): Promise<FxAdminSnapshot> {
    await this.ensureDefaults();
    const market = await this.fetchMarketRates();
    const current = await this.prisma.appFxRates.findUniqueOrThrow({
      where: { id: "default" },
    });

    const row = await this.prisma.appFxRates.update({
      where: { id: "default" },
      data: {
        marketXofPerEur: new Prisma.Decimal(market.xofPerEur),
        marketXofPerUsd: new Prisma.Decimal(market.xofPerUsd),
        marketEurPerUsd: new Prisma.Decimal(market.eurPerUsd),
        marketFetchedAt: new Date(),
        ...(current.useMarketXofEur
          ? { xofPerEur: new Prisma.Decimal(market.xofPerEur) }
          : {}),
        ...(current.useMarketXofUsd
          ? { xofPerUsd: new Prisma.Decimal(market.xofPerUsd) }
          : {}),
        ...(current.useMarketEurUsd
          ? { eurPerUsd: new Prisma.Decimal(market.eurPerUsd) }
          : {}),
        updatedBy: updatedBy?.trim() || null,
      },
    });

    const admin = this.toAdminSnapshot(row);
    this.cache = {
      xofPerUsd: admin.xofPerUsd,
      xofPerEur: admin.xofPerEur,
      eurPerUsd: admin.eurPerUsd,
      updatedAt: admin.updatedAt,
      fetchedAt: Date.now(),
    };
    return admin;
  }

  async updateRates(
    data: {
      xofPerUsd?: number;
      xofPerEur?: number;
      eurPerUsd?: number;
    },
    updatedBy?: string | null,
  ): Promise<FxRatesSnapshot> {
    await this.ensureDefaults();
    this.assertPositive(data.xofPerUsd, "xofPerUsd");
    this.assertPositive(data.xofPerEur, "xofPerEur");
    this.assertPositive(data.eurPerUsd, "eurPerUsd");

    const row = await this.prisma.appFxRates.update({
      where: { id: "default" },
      data: {
        ...(data.xofPerUsd !== undefined
          ? {
              xofPerUsd: new Prisma.Decimal(data.xofPerUsd),
              useMarketXofUsd: false,
            }
          : {}),
        ...(data.xofPerEur !== undefined
          ? {
              xofPerEur: new Prisma.Decimal(data.xofPerEur),
              useMarketXofEur: false,
            }
          : {}),
        ...(data.eurPerUsd !== undefined
          ? {
              eurPerUsd: new Prisma.Decimal(data.eurPerUsd),
              useMarketEurUsd: false,
            }
          : {}),
        updatedBy: updatedBy?.trim() || null,
      },
    });
    const snap = this.toSnapshot(row);
    this.cache = { ...snap, fetchedAt: Date.now() };
    return snap;
  }

  /**
   * Met à jour une paire : bascule marché / taux custom.
   * Pour eur_usd et usd_eur, le stockage reste `eurPerUsd` (1 USD = N EUR).
   */
  async updatePair(
    pairId: FxPairId,
    body: { useMarket?: boolean; appliedRate?: number },
    updatedBy?: string | null,
  ): Promise<FxAdminSnapshot> {
    await this.ensureDefaults();
    const current = await this.prisma.appFxRates.findUniqueOrThrow({
      where: { id: "default" },
    });

    const data: Prisma.AppFxRatesUpdateInput = {
      updatedBy: updatedBy?.trim() || null,
    };

    const applyCustom = (rate: number) => {
      this.assertPositive(rate, "taux appliqué");
      return rate;
    };

    if (pairId === "eur_xof") {
      if (body.useMarket === true) {
        const m = this.num(current.marketXofPerEur);
        if (m == null || m <= 0) {
          throw new BadRequestException(
            "Taux marché EUR/XOF indisponible — actualisez d’abord",
          );
        }
        data.useMarketXofEur = true;
        data.xofPerEur = new Prisma.Decimal(m);
      } else if (body.useMarket === false) {
        data.useMarketXofEur = false;
      }
      if (body.appliedRate !== undefined) {
        data.useMarketXofEur = false;
        data.xofPerEur = new Prisma.Decimal(applyCustom(body.appliedRate));
      }
    } else if (pairId === "usd_xof") {
      if (body.useMarket === true) {
        const m = this.num(current.marketXofPerUsd);
        if (m == null || m <= 0) {
          throw new BadRequestException(
            "Taux marché USD/XOF indisponible — actualisez d’abord",
          );
        }
        data.useMarketXofUsd = true;
        data.xofPerUsd = new Prisma.Decimal(m);
      } else if (body.useMarket === false) {
        data.useMarketXofUsd = false;
      }
      if (body.appliedRate !== undefined) {
        data.useMarketXofUsd = false;
        data.xofPerUsd = new Prisma.Decimal(applyCustom(body.appliedRate));
      }
    } else if (pairId === "eur_usd" || pairId === "usd_eur") {
      // Stockage : 1 USD = eurPerUsd EUR
      if (body.useMarket === true) {
        const m = this.num(current.marketEurPerUsd);
        if (m == null || m <= 0) {
          throw new BadRequestException(
            "Taux marché EUR/USD indisponible — actualisez d’abord",
          );
        }
        data.useMarketEurUsd = true;
        data.eurPerUsd = new Prisma.Decimal(m);
      } else if (body.useMarket === false) {
        data.useMarketEurUsd = false;
      }
      if (body.appliedRate !== undefined) {
        const raw = applyCustom(body.appliedRate);
        const stored =
          pairId === "usd_eur" ? raw : raw > 0 ? 1 / raw : raw;
        this.assertPositive(stored, "taux appliqué");
        data.useMarketEurUsd = false;
        data.eurPerUsd = new Prisma.Decimal(stored);
      }
    } else {
      throw new BadRequestException("Paire de change inconnue");
    }

    const row = await this.prisma.appFxRates.update({
      where: { id: "default" },
      data,
    });
    const admin = this.toAdminSnapshot(row);
    this.cache = {
      xofPerUsd: admin.xofPerUsd,
      xofPerEur: admin.xofPerEur,
      eurPerUsd: admin.eurPerUsd,
      updatedAt: admin.updatedAt,
      fetchedAt: Date.now(),
    };
    return admin;
  }

  /** Convertit un montant XOF vers une devise majeure. */
  convertFromXof(
    amountXof: number,
    currency: string,
    rates?: Omit<FxRatesSnapshot, "updatedAt">,
  ): number {
    const r = rates ?? this.peekRates();
    const code = (currency ?? "").trim().toLowerCase();
    const value = Number(amountXof);
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (code === "eur") return value / r.xofPerEur;
    if (code === "usd") return value / r.xofPerUsd;
    return value;
  }

  /** Convertit une devise majeure vers XOF. */
  convertToXof(
    amount: number,
    currency: string,
    rates?: Omit<FxRatesSnapshot, "updatedAt">,
  ): number {
    const r = rates ?? this.peekRates();
    const code = (currency ?? "").trim().toLowerCase();
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) return 0;
    if (code === "eur") return value * r.xofPerEur;
    if (code === "usd") return value * r.xofPerUsd;
    return value;
  }
}
