import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";

export type LegalSettingsDto = {
  siege: string;
  rccm: string;
  ninea: string;
  representant: string;
  fonction: string;
  updatedAt: string | null;
};

@Injectable()
export class LegalSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  private async ensureRow() {
    return this.prisma.appLegalSettings.upsert({
      where: { id: "default" },
      create: { id: "default" },
      update: {},
    });
  }

  async getSettings(): Promise<LegalSettingsDto> {
    const row = await this.ensureRow();
    return {
      siege: row.siege?.trim() || "",
      rccm: row.rccm?.trim() || "",
      ninea: row.ninea?.trim() || "",
      representant: row.representant?.trim() || "",
      fonction: row.fonction?.trim() || "",
      updatedAt: row.updatedAt?.toISOString() ?? null,
    };
  }

  async updateSettings(
    body: Partial<{
      siege: string;
      rccm: string;
      ninea: string;
      representant: string;
      fonction: string;
    }>,
    updatedBy?: string | null,
  ): Promise<LegalSettingsDto> {
    await this.ensureRow();
    const data: {
      siege?: string | null;
      rccm?: string | null;
      ninea?: string | null;
      representant?: string | null;
      fonction?: string | null;
      updatedBy?: string | null;
    } = { updatedBy: updatedBy || null };

    if (body.siege !== undefined) {
      data.siege = String(body.siege || "").trim() || null;
    }
    if (body.rccm !== undefined) {
      data.rccm = String(body.rccm || "").trim() || null;
    }
    if (body.ninea !== undefined) {
      data.ninea = String(body.ninea || "").trim() || null;
    }
    if (body.representant !== undefined) {
      data.representant = String(body.representant || "").trim() || null;
    }
    if (body.fonction !== undefined) {
      data.fonction = String(body.fonction || "").trim() || null;
    }

    await this.prisma.appLegalSettings.update({
      where: { id: "default" },
      data,
    });
    return this.getSettings();
  }
}
