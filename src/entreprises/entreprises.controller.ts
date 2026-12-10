import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { EntreprisesService } from "./entreprises.service.js";
import { CreerSouscriptionEntrepriseDto } from "./dto/creer-souscription.dto.js";
import { CreerEntrepriseSiteDto } from "./dto/creer-site.dto.js";
import { CreerEntrepriseDemandeDto } from "./dto/creer-demande.dto.js";
import { InitFactureStripeDto } from "./dto/init-facture-stripe.dto.js";
import { InitFactureSamirPayDto } from "./dto/init-facture-samirpay.dto.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { RolesGuard } from "../auth/guards/roles.guard.js";
import { Roles } from "../auth/decorators/roles.decorator.js";
import {
  CurrentUser,
  CurrentUserPayload,
} from "../auth/decorators/current-user.decorator.js";
import { StatutEntrepriseDemande } from "../../generated/prisma/client.js";

@Controller("entreprises")
export class EntreprisesController {
  constructor(private readonly entreprisesService: EntreprisesService) {}

  private extractSuiviToken(
    headers: Record<string, string | string[] | undefined>,
    bodyToken?: string,
  ) {
    if (bodyToken?.trim()) return bodyToken.trim();
    const auth = headers.authorization || headers.Authorization;
    const raw = Array.isArray(auth) ? auth[0] : auth;
    if (raw?.startsWith("Bearer ")) return raw.slice(7).trim();
    const custom = headers["x-suivi-token"] || headers["X-Suivi-Token"];
    const customRaw = Array.isArray(custom) ? custom[0] : custom;
    return String(customRaw || "").trim();
  }

  /** Catalogue public des offres B2B (+ tableau de comparaison). */
  @Get("offres")
  async listOffres() {
    await this.entreprisesService.ensureCatalogSeeded();
    return this.entreprisesService.listOffresPubliques();
  }

  /** Demande de souscription depuis la landing (+ documents PDF). */
  @Post("souscriptions")
  createSouscription(@Body() dto: CreerSouscriptionEntrepriseDto) {
    return this.entreprisesService.creerSouscription(dto);
  }

  /**
   * Vérifie qu’un e-mail peut servir à une souscription B2B
   * (pas déjà client / prestataire / compte interne).
   * Déclaré avant :reference pour éviter d’être capturé comme référence.
   */
  @Get("souscriptions/check-email")
  checkSouscriptionEmail(@Query("email") email?: string) {
    return this.entreprisesService.checkEmailDisponiblePourSouscription(email);
  }

  /** Connexion espace de suivi (numéro de dossier + mot de passe). */
  @Post("souscriptions/suivi/login")
  loginSuivi(
    @Body() body: { reference?: string; password?: string },
  ) {
    return this.entreprisesService.loginSuiviSouscription(
      body?.reference ?? "",
      body?.password ?? "",
    );
  }

  /** Détail suivi authentifié. */
  @Get("souscriptions/suivi/me")
  getSuiviMe(
    @Headers() headers: Record<string, string | string[] | undefined>,
  ) {
    const token = this.extractSuiviToken(headers);
    return this.entreprisesService.getSouscriptionSuivi(token);
  }

  /** Remplacement de documents (quand l’admin les demande). */
  @Post("souscriptions/suivi/documents")
  replaceSuiviDocs(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body()
    body: {
      token?: string;
      bonDeCommande?: { url: string; fileName?: string };
      ninea?: { url: string; fileName?: string };
      rccm?: { url: string; fileName?: string };
      pieceIdentite?: { url: string; fileName?: string };
    },
  ) {
    const token = this.extractSuiviToken(headers, body?.token);
    return this.entreprisesService.replaceDocumentsSuivi(token, body || {});
  }

  /** Signature électronique du contrat (image manuscrite ou upload). */
  @Post("souscriptions/suivi/signer")
  signerContrat(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: { token?: string; signatureUrl?: string },
    @Req() req: { ip?: string; headers?: Record<string, string | undefined> },
  ) {
    const token = this.extractSuiviToken(headers, body?.token);
    const forwarded = req.headers?.["x-forwarded-for"];
    const ip =
      (typeof forwarded === "string" ? forwarded.split(",")[0] : undefined) ||
      req.ip;
    return this.entreprisesService.signerContratSuivi(
      token,
      { signatureUrl: body?.signatureUrl },
      ip,
    );
  }

  /** Offre sur devis : le client accepte, refuse ou demande une modification. */
  @Post("souscriptions/suivi/devis")
  repondreDevis(
    @Headers() headers: Record<string, string | string[] | undefined>,
    @Body() body: { token?: string; action?: string; message?: string },
  ) {
    const token = this.extractSuiviToken(headers, body?.token);
    return this.entreprisesService.repondreDevisSuivi(token, {
      action: body?.action,
      message: body?.message,
    });
  }

  /** Indique qu’un suivi protégé est requis (référence seule). */
  @Get("souscriptions/:reference")
  getSouscription(@Param("reference") reference: string) {
    return this.entreprisesService.getSouscriptionByReference(reference);
  }

  @Get("me")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  me(@CurrentUser() user: CurrentUserPayload) {
    return this.entreprisesService.getMonEspace(user.userId);
  }

  @Patch("me/password")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  changePassword(
    @CurrentUser() user: CurrentUserPayload,
    @Body() body: { currentPassword?: string; newPassword?: string },
  ) {
    return this.entreprisesService.changePasswordEntreprise(
      user.userId,
      body?.currentPassword,
      body?.newPassword,
    );
  }

  @Get("sites")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  listSites(@CurrentUser() user: CurrentUserPayload) {
    return this.entreprisesService.listSites(user.userId);
  }

  @Post("sites")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  createSite(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: CreerEntrepriseSiteDto,
  ) {
    return this.entreprisesService.createSite(user.userId, dto);
  }

  @Patch("sites/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  updateSite(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() dto: CreerEntrepriseSiteDto,
  ) {
    return this.entreprisesService.updateSite(user.userId, id, dto);
  }

  @Delete("sites/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  deleteSite(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.entreprisesService.deleteSite(user.userId, id);
  }

  @Get("demandes")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  listDemandes(@CurrentUser() user: CurrentUserPayload) {
    return this.entreprisesService.listDemandes(user.userId);
  }

  @Get("demandes/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  getDemande(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
  ) {
    return this.entreprisesService.getDemande(user.userId, id);
  }

  @Post("demandes")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  createDemande(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: CreerEntrepriseDemandeDto,
  ) {
    return this.entreprisesService.createDemande(user.userId, dto);
  }

  @Patch("demandes/:id")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  updateDemande(
    @CurrentUser() user: CurrentUserPayload,
    @Param("id") id: string,
    @Body() body: { statut?: StatutEntrepriseDemande },
  ) {
    return this.entreprisesService.updateDemandeStatut(
      user.userId,
      id,
      body.statut ?? StatutEntrepriseDemande.ANNULEE,
    );
  }

  @Get("factures")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  listFactures(@CurrentUser() user: CurrentUserPayload) {
    return this.entreprisesService.listFactures(user.userId);
  }

  /** Checkout Stripe — virement bancaire pour une facture entreprise. */
  @Post("factures/paiement/stripe/init")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  initFactureStripe(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: InitFactureStripeDto,
  ) {
    return this.entreprisesService.initFactureStripeCheckout(user.userId, dto);
  }

  /** Statut d'une session Checkout Stripe (retour success_url). */
  @Get("factures/paiement/stripe/status")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  factureStripeStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Query("sessionId") sessionId: string,
  ) {
    return this.entreprisesService.getFactureStripeStatus(
      user.userId,
      sessionId ?? "",
    );
  }

  /** Init SamirPay (Wave / Orange Money / Free Money / CB). */
  @Post("factures/paiement/samirpay/init")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  initFactureSamirPay(
    @CurrentUser() user: CurrentUserPayload,
    @Body() dto: InitFactureSamirPayDto,
  ) {
    return this.entreprisesService.initFactureSamirPayCheckout(
      user.userId,
      dto,
    );
  }

  /** Statut / confirmation SamirPay d’une facture entreprise. */
  @Get("factures/paiement/samirpay/status")
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles("ENTREPRISE")
  factureSamirPayStatus(
    @CurrentUser() user: CurrentUserPayload,
    @Query("token") token: string,
  ) {
    return this.entreprisesService.getFactureSamirPayStatus(
      user.userId,
      token ?? "",
    );
  }
}
