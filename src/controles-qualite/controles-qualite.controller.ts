import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { RolesGuard } from "../auth/guards/roles.guard.js";
import { Roles } from "../auth/decorators/roles.decorator.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "../auth/decorators/current-user.decorator.js";
import { ControlesQualiteService } from "./controles-qualite.service.js";

@Controller()
export class ControlesQualiteController {
  constructor(private readonly controles: ControlesQualiteService) {}

  // ─── Admin ───────────────────────────────────────────────────────────────

  @Get("admin/controles-qualite")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  listAdmin(
    @Query("statut") statut?: string,
    @Query("superviseurId") superviseurId?: string,
    @Query("nonAffectes") nonAffectes?: string,
  ) {
    return this.controles.listAdmin({
      statut,
      superviseurId,
      nonAffectes: nonAffectes === "1" || nonAffectes === "true",
    });
  }

  @Get("admin/controles-qualite/charge")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  charge() {
    return this.controles.chargeSuperviseurs();
  }

  @Post("admin/controles-qualite/repartir")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  repartir() {
    return this.controles.repartirNonAffectes();
  }

  @Get("admin/controles-qualite/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  getAdmin(@Param("id") id: string) {
    return this.controles.getById(id);
  }

  @Post("admin/controles-qualite/:id/reaffecter")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  reaffecter(
    @Param("id") id: string,
    @Body() body: { superviseurId?: string | null; auto?: boolean },
  ) {
    return this.controles.reaffecter(id, body ?? {});
  }

  @Patch("admin/controles-qualite/:id/demarrer")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  demarrerAdmin(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.controles.demarrer(user.userId, id, true);
  }

  @Patch("admin/controles-qualite/:id/valider")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  validerAdmin(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { note?: string },
  ) {
    return this.controles.valider(user.userId, id, body ?? {}, true);
  }

  @Patch("admin/controles-qualite/:id/anomalie")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ADMIN")
  anomalieAdmin(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { note?: string; photos?: string[] },
  ) {
    return this.controles.signalerAnomalie(user.userId, id, body ?? {}, true);
  }

  // ─── Espace superviseur ──────────────────────────────────────────────────

  @Get("superviseur/dashboard")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  dashboard(@CurrentUser() user: CurrentUserPayload) {
    return this.controles.dashboardForSuperviseurUser(user.userId);
  }

  @Patch("superviseur/me")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  updateProfil(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { telephone?: string; email?: string },
  ) {
    return this.controles.updateProfilSuperviseur(user.userId, body ?? {});
  }

  @Patch("superviseur/me/password")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  changePassword(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { currentPassword?: string; newPassword?: string },
  ) {
    return this.controles.changePasswordSuperviseur(
      user.userId,
      body?.currentPassword,
      body?.newPassword,
    );
  }

  @Patch("superviseur/disponibilite")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  setDisponibilite(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { disponible?: boolean },
  ) {
    return this.controles.setDisponible(
      user.userId,
      body?.disponible !== false,
    );
  }

  @Get("superviseur/controles")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  listMine(
    @CurrentUser() user: CurrentUserPayload,
    @Query("statut") statut?: string,
  ) {
    return this.controles.listForSuperviseurUser(user.userId, { statut });
  }

  @Get("superviseur/controles/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  getMine(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.controles.getForSuperviseurUser(user.userId, id);
  }

  @Patch("superviseur/controles/:id/demarrer")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  demarrer(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.controles.demarrer(user.userId, id);
  }

  @Patch("superviseur/controles/:id/valider")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  valider(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { note?: string; rapport?: Record<string, unknown> },
  ) {
    return this.controles.valider(user.userId, id, body ?? {});
  }

  @Patch("superviseur/controles/:id/rapport")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  saveRapport(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { rapport?: Record<string, unknown> },
  ) {
    return this.controles.saveRapport(user.userId, id, body ?? {});
  }

  @Patch("superviseur/controles/:id/anomalie")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("SUPERVISEUR")
  anomalie(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { note?: string; photos?: string[] },
  ) {
    return this.controles.signalerAnomalie(user.userId, id, body ?? {});
  }
}
