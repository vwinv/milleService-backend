import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

export type FxRatesSnapshot = {
  xofPerUsd: number;
  xofPerEur: number;
  eurPerUsd: number;
  updatedAt: string | null;
};

const DEFAULTS: Omit<FxRatesSnapshot, "updatedAt"> = {
  xofPerUsd: 600,
  xofPerEur: 655,
  eurPerUsd: 0.92,
};

@Injectable()
export class FxRatesService {
  private cache: (FxRatesSnapshot & { fetchedAt: number }) | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async ensureDefaults(): Promise<void> {
    await this.prisma.appFxRates.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        xofPerUsd: new Prisma.Decimal(DEFAULTS.xofPerUsd),
        xofPerEur: new Prisma.Decimal(DEFAULTS.xofPerEur),
        eurPerUsd: new Prisma.Decimal(DEFAULTS.eurPerUsd),
      },
      update: {},
    });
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

  async updateRates(
    data: {
      xofPerUsd?: number;
      xofPerEur?: number;
      eurPerUsd?: number;
    },
    updatedBy?: string | null,
  ): Promise<FxRatesSnapshot> {
    await this.ensureDefaults();
    const nextUsd = data.xofPerUsd;
    const nextEur = data.xofPerEur;
    const nextCross = data.eurPerUsd;

    const positive = (n: number | undefined, label: string) => {
      if (n === undefined) return;
      if (!Number.isFinite(n) || n <= 0) {
        throw new BadRequestException(`${label} doit être un nombre > 0`);
      }
    };
    positive(nextUsd, "xofPerUsd");
    positive(nextEur, "xofPerEur");
    positive(nextCross, "eurPerUsd");

    const row = await this.prisma.appFxRates.update({
      where: { id: "default" },
      data: {
        ...(nextUsd !== undefined
          ? { xofPerUsd: new Prisma.Decimal(nextUsd) }
          : {}),
        ...(nextEur !== undefined
          ? { xofPerEur: new Prisma.Decimal(nextEur) }
          : {}),
        ...(nextCross !== undefined
          ? { eurPerUsd: new Prisma.Decimal(nextCross) }
          : {}),
        updatedBy: updatedBy?.trim() || null,
      },
    });
    const snap = this.toSnapshot(row);
    this.cache = { ...snap, fetchedAt: Date.now() };
    return snap;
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
