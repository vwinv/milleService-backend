import { BadRequestException, Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import { AppPlatform } from "../../generated/prisma/client.js";
import {
  compareVersions,
  parseBuildNumber,
} from "./version-compare.util.js";

export type VersionCheckResult = {
  platform: AppPlatform;
  enabled: boolean;
  updateRequired: boolean;
  updateRecommended: boolean;
  currentVersion: string;
  currentBuildNumber: number | null;
  minVersion: string;
  latestVersion: string;
  minBuildNumber: number | null;
  storeUrl: string | null;
  message: string | null;
};

@Injectable()
export class AppVersionService {
  constructor(private readonly prisma: PrismaService) {}

  private normalizePlatform(raw: string): AppPlatform {
    const v = raw.trim().toUpperCase();
    if (v === "IOS" || v === "IPHONE" || v === "IPAD") return AppPlatform.IOS;
    if (v === "ANDROID") return AppPlatform.ANDROID;
    throw new BadRequestException("platform invalide (ios|android)");
  }

  async ensureDefaults(): Promise<void> {
    for (const platform of [AppPlatform.IOS, AppPlatform.ANDROID]) {
      await this.prisma.appVersionPolicy.upsert({
        where: { platform },
        create: {
          platform,
          minVersion: "1.0.0",
          latestVersion: "1.0.0",
          forceMessage:
            "Une nouvelle version de Mille Services est requise pour continuer.",
          softMessage:
            "Une nouvelle version de Mille Services est disponible.",
          enabled: true,
        },
        update: {},
      });
    }
  }

  async listPolicies() {
    await this.ensureDefaults();
    return this.prisma.appVersionPolicy.findMany({
      orderBy: { platform: "asc" },
    });
  }

  async updatePolicy(
    platformRaw: string,
    data: {
      minVersion?: string;
      latestVersion?: string;
      minBuildNumber?: number | null;
      storeUrl?: string | null;
      forceMessage?: string | null;
      softMessage?: string | null;
      enabled?: boolean;
    },
  ) {
    const platform = this.normalizePlatform(platformRaw);
    await this.ensureDefaults();

    const minVersion = data.minVersion?.trim();
    const latestVersion = data.latestVersion?.trim();
    if (minVersion != null && !/^\d+(\.\d+){0,2}/.test(minVersion)) {
      throw new BadRequestException("minVersion invalide");
    }
    if (latestVersion != null && !/^\d+(\.\d+){0,2}/.test(latestVersion)) {
      throw new BadRequestException("latestVersion invalide");
    }

    return this.prisma.appVersionPolicy.update({
      where: { platform },
      data: {
        ...(minVersion != null ? { minVersion } : {}),
        ...(latestVersion != null ? { latestVersion } : {}),
        ...(data.minBuildNumber !== undefined
          ? { minBuildNumber: data.minBuildNumber }
          : {}),
        ...(data.storeUrl !== undefined
          ? { storeUrl: data.storeUrl?.trim() || null }
          : {}),
        ...(data.forceMessage !== undefined
          ? { forceMessage: data.forceMessage?.trim() || null }
          : {}),
        ...(data.softMessage !== undefined
          ? { softMessage: data.softMessage?.trim() || null }
          : {}),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
      },
    });
  }

  async check(params: {
    platform: string;
    version: string;
    buildNumber?: string | number | null;
  }): Promise<VersionCheckResult> {
    const platform = this.normalizePlatform(params.platform);
    await this.ensureDefaults();
    const policy = await this.prisma.appVersionPolicy.findUniqueOrThrow({
      where: { platform },
    });

    const currentVersion = String(params.version ?? "").trim() || "0.0.0";
    const currentBuild =
      parseBuildNumber(params.buildNumber) ??
      parseBuildNumber(params.version);

    if (!policy.enabled) {
      return {
        platform,
        enabled: false,
        updateRequired: false,
        updateRecommended: false,
        currentVersion,
        currentBuildNumber: currentBuild,
        minVersion: policy.minVersion,
        latestVersion: policy.latestVersion,
        minBuildNumber: policy.minBuildNumber,
        storeUrl: policy.storeUrl,
        message: null,
      };
    }

    const belowMin = compareVersions(currentVersion, policy.minVersion) < 0;
    const belowMinBuild =
      !belowMin &&
      policy.minBuildNumber != null &&
      currentBuild != null &&
      compareVersions(currentVersion, policy.minVersion) === 0 &&
      currentBuild < policy.minBuildNumber;

    const updateRequired = belowMin || belowMinBuild;
    const belowLatest =
      !updateRequired &&
      compareVersions(currentVersion, policy.latestVersion) < 0;
    const updateRecommended = belowLatest;

    return {
      platform,
      enabled: true,
      updateRequired,
      updateRecommended,
      currentVersion,
      currentBuildNumber: currentBuild,
      minVersion: policy.minVersion,
      latestVersion: policy.latestVersion,
      minBuildNumber: policy.minBuildNumber,
      storeUrl: policy.storeUrl,
      message: updateRequired
        ? policy.forceMessage
        : updateRecommended
          ? policy.softMessage
          : null,
    };
  }
}
