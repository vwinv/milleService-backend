import { Controller, Get, Query } from "@nestjs/common";
import { AppVersionService } from "./app-version.service.js";

/** Endpoint public — l’app mobile vérifie si une mise à jour est nécessaire. */
@Controller("app")
export class AppVersionController {
  constructor(private readonly appVersion: AppVersionService) {}

  @Get("version-check")
  check(
    @Query("platform") platform?: string,
    @Query("version") version?: string,
    @Query("buildNumber") buildNumber?: string,
  ) {
    return this.appVersion.check({
      platform: platform ?? "",
      version: version ?? "",
      buildNumber,
    });
  }
}
