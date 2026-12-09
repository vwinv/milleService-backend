import {
  BadRequestException,
  Injectable,
  OnModuleInit,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

export type CommissionSettingsSnapshot = {
  defaultRate: number;
  updatedAt: string | null;
};

export type CommissionPublicSnapshot = {
  defaultRate: number;
  /** Overrides par métier (fraction 0–1). Absent = taux global. */
  byServiceId: Record<string, number>;
  updatedAt: string | null;
};

const DEFAULT_RATE = 0.35;

@Injectable()
export class CommissionService implements OnModuleInit {
  private cache: (CommissionSettingsSnapshot & { fetchedAt: number }) | null =
    null;
  private overridesCache: {
    byServiceId: Record<string, number>;
    fetchedAt: number;
  } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    try {
      await this.getSettings(true);
      await this.getServiceOverrides(true);
    } catch {
      // DB maybe not ready yet — defaults remain until first successful read.
    }
  }

  async ensureDefaults(): Promise<void> {
    await this.prisma.appCommissionSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        defaultRate: new Prisma.Decimal(DEFAULT_RATE),
      },
      update: {},
    });
  }

  /** Invalide les caches mémoire (après écriture hors setServiceRate / updateSettings). */
  invalidateCaches(): void {
    this.cache = null;
    this.overridesCache = null;
  }

  private clampRate(n: number): number {
    return Math.min(1, Math.max(0, n));
  }

  private parseRate(raw: unknown): number | null {
    if (raw == null || raw === "") return null;
    const n =
      typeof raw === "number"
        ? raw
        : Number(String(raw).replace(",", ".").trim());
    if (!Number.isFinite(n)) return null;
    return this.clampRate(n);
  }

  /**
   * Accepte fraction (0–1) ou pourcentage (2–100) → fraction 0–1.
   * Rejette (1, 2) comme ambigu (1,5 pourrait être 1,5 % ou une fraction invalide).
   */
  normalizeIncomingRate(raw: unknown): number {
    if (raw == null || raw === "") {
      throw new BadRequestException("Taux de commission invalide");
    }
    const n =
      typeof raw === "number"
        ? raw
        : Number(String(raw).replace(",", ".").trim());
    if (!Number.isFinite(n) || n < 0) {
      throw new BadRequestException("Taux de commission invalide");
    }
    if (n > 100) {
      throw new BadRequestException("Taux de commission invalide (max 100 %)");
    }
    if (n > 1 && n < 2) {
      throw new BadRequestException(
        "Taux ambigu : utilisez une fraction (ex. 0,35) ou un pourcentage (ex. 35)",
      );
    }
    if (n > 1) {
      return this.clampRate(n / 100);
    }
    return this.clampRate(n);
  }

  private toSnapshot(row: {
    defaultRate: Prisma.Decimal;
    updatedAt: Date;
  }): CommissionSettingsSnapshot {
    return {
      defaultRate: this.clampRate(Number(row.defaultRate)),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getSettings(forceRefresh = false): Promise<CommissionSettingsSnapshot> {
    if (
      !forceRefresh &&
      this.cache &&
      Date.now() - this.cache.fetchedAt < 60_000
    ) {
      const { fetchedAt: _, ...snap } = this.cache;
      return snap;
    }
    await this.ensureDefaults();
    const row = await this.prisma.appCommissionSettings.findUniqueOrThrow({
      where: { id: "default" },
    });
    const snap = this.toSnapshot(row);
    this.cache = { ...snap, fetchedAt: Date.now() };
    return snap;
  }

  /** Sync — cache ou défaut (chemins chauds). */
  peekDefaultRate(): number {
    if (this.cache) return this.cache.defaultRate;
    return DEFAULT_RATE;
  }

  /**
   * Résout le taux effectif : override métier si fourni, sinon global.
   * `serviceRate` = Decimal|number|null du Service.commissionRate.
   */
  resolveRate(serviceRate?: unknown): number {
    const override = this.parseRate(
      serviceRate != null &&
        typeof serviceRate === "object" &&
        "toNumber" in (serviceRate as object)
        ? Number(serviceRate as Prisma.Decimal)
        : serviceRate,
    );
    if (override != null) return override;
    return this.peekDefaultRate();
  }

  async resolveRateForServiceId(serviceId?: string | null): Promise<number> {
    if (!serviceId) {
      const s = await this.getSettings();
      return s.defaultRate;
    }
    const row = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { commissionRate: true },
    });
    await this.getSettings();
    return this.resolveRate(row?.commissionRate ?? null);
  }

  async updateDefaultRate(
    rawRate: unknown,
    updatedBy?: string | null,
  ): Promise<CommissionSettingsSnapshot> {
    const rate = this.normalizeIncomingRate(rawRate);
    await this.ensureDefaults();
    const row = await this.prisma.appCommissionSettings.update({
      where: { id: "default" },
      data: {
        defaultRate: new Prisma.Decimal(rate),
        updatedBy: updatedBy?.trim() || null,
      },
    });
    const snap = this.toSnapshot(row);
    this.cache = { ...snap, fetchedAt: Date.now() };
    return snap;
  }

  async setServiceRate(
    serviceId: string,
    rawRate: unknown | null,
  ): Promise<{ serviceId: string; commissionRate: number | null }> {
    const existing = await this.prisma.service.findUnique({
      where: { id: serviceId },
      select: { id: true },
    });
    if (!existing) {
      throw new BadRequestException("Métier introuvable");
    }
    let next: Prisma.Decimal | null = null;
    if (rawRate !== null && rawRate !== undefined && rawRate !== "") {
      next = new Prisma.Decimal(this.normalizeIncomingRate(rawRate));
    }
    const updated = await this.prisma.service.update({
      where: { id: serviceId },
      data: { commissionRate: next },
      select: { id: true, commissionRate: true },
    });
    this.overridesCache = null;
    return {
      serviceId: updated.id,
      commissionRate:
        updated.commissionRate != null
          ? this.clampRate(Number(updated.commissionRate))
          : null,
    };
  }

  async updateSettings(
    body: {
      defaultRate?: unknown;
      serviceRates?: Array<{ serviceId: string; rate: unknown | null }>;
    },
    updatedBy?: string | null,
  ): Promise<CommissionPublicSnapshot> {
    await this.ensureDefaults();

    const nextDefault =
      body.defaultRate !== undefined
        ? this.normalizeIncomingRate(body.defaultRate)
        : undefined;

    const serviceUpdates: Array<{
      serviceId: string;
      rate: Prisma.Decimal | null;
    }> = [];

    if (Array.isArray(body.serviceRates)) {
      for (const item of body.serviceRates) {
        if (!item?.serviceId) continue;
        let next: Prisma.Decimal | null = null;
        if (item.rate !== null && item.rate !== undefined && item.rate !== "") {
          next = new Prisma.Decimal(this.normalizeIncomingRate(item.rate));
        }
        serviceUpdates.push({ serviceId: item.serviceId, rate: next });
      }
    }

    if (serviceUpdates.length > 0) {
      const ids = serviceUpdates.map((u) => u.serviceId);
      const found = await this.prisma.service.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });
      if (found.length !== new Set(ids).size) {
        throw new BadRequestException("Métier introuvable");
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (nextDefault !== undefined) {
        await tx.appCommissionSettings.update({
          where: { id: "default" },
          data: {
            defaultRate: new Prisma.Decimal(nextDefault),
            updatedBy: updatedBy?.trim() || null,
          },
        });
      }

      if (serviceUpdates.length === 0) return;

      const allNull = serviceUpdates.every((u) => u.rate == null);
      if (allNull) {
        await tx.service.updateMany({
          where: { id: { in: serviceUpdates.map((u) => u.serviceId) } },
          data: { commissionRate: null },
        });
        return;
      }

      for (const u of serviceUpdates) {
        await tx.service.update({
          where: { id: u.serviceId },
          data: { commissionRate: u.rate },
        });
      }
    });

    this.invalidateCaches();
    return this.getPublicSnapshot(true);
  }

  async getServiceOverrides(
    forceRefresh = false,
  ): Promise<Record<string, number>> {
    if (
      !forceRefresh &&
      this.overridesCache &&
      Date.now() - this.overridesCache.fetchedAt < 60_000
    ) {
      return { ...this.overridesCache.byServiceId };
    }
    const rows = await this.prisma.service.findMany({
      where: { commissionRate: { not: null } },
      select: { id: true, commissionRate: true },
    });
    const byServiceId: Record<string, number> = {};
    for (const r of rows) {
      if (r.commissionRate == null) continue;
      byServiceId[r.id] = this.clampRate(Number(r.commissionRate));
    }
    this.overridesCache = { byServiceId, fetchedAt: Date.now() };
    return { ...byServiceId };
  }

  async getPublicSnapshot(
    forceRefresh = false,
  ): Promise<CommissionPublicSnapshot> {
    const settings = await this.getSettings(forceRefresh);
    const byServiceId = await this.getServiceOverrides(forceRefresh);
    return {
      defaultRate: settings.defaultRate,
      byServiceId,
      updatedAt: settings.updatedAt,
    };
  }

  /** Liste admin : métiers + taux effectif / override. */
  async listServicesWithRates() {
    const settings = await this.getSettings(true);
    const rows = await this.prisma.service.findMany({
      orderBy: { libelle: "asc" },
      select: {
        id: true,
        libelle: true,
        slug: true,
        icone: true,
        actif: true,
        commissionRate: true,
      },
    });
    return {
      defaultRate: settings.defaultRate,
      updatedAt: settings.updatedAt,
      items: rows.map((s) => {
        const override =
          s.commissionRate != null
            ? this.clampRate(Number(s.commissionRate))
            : null;
        return {
          id: s.id,
          libelle: s.libelle,
          slug: s.slug,
          icone: s.icone,
          actif: s.actif,
          commissionRate: override,
          effectiveRate: override ?? settings.defaultRate,
          usesDefault: override == null,
        };
      }),
    };
  }
}
