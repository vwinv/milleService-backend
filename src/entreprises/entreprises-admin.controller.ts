import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { EntreprisesService } from "./entreprises.service.js";
import { JwtAuthGuard } from "../auth/guards/jwt-auth.guard.js";
import { RolesGuard } from "../auth/guards/roles.guard.js";
import { Roles } from "../auth/decorators/roles.decorator.js";
import {
  StatutDocumentSouscription,
  StatutEntrepriseDemande,
  StatutSouscriptionEntreprise,
  TypeDocumentSouscription,
} from "../../generated/prisma/client.js";
import { AdminAuditInterceptor } from "../admin/admin-audit.interceptor.js";

@Controller("admin")
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("ADMIN")
@UseInterceptors(AdminAuditInterceptor)
export class EntreprisesAdminController {
  constructor(private readonly entreprisesService: EntreprisesService) {}

  @Get("offres-entreprises")
  listOffres() {
    return this.entreprisesService.listOffresAdmin();
  }

  @Post("offres-entreprises")
  createOffre(
    @Body()
    body: {
      code?: string;
      name?: string;
      tag?: string;
      featured?: boolean;
      price?: number | null;
      unit?: string;
      description?: string;
      cta?: string;
      included?: string[] | string;
      conditions?: string[] | string;
      advantages?: string[] | string;
      ordre?: number;
      actif?: boolean;
    },
  ) {
    return this.entreprisesService.createOffreAdmin(body);
  }

  @Post("offres-entreprises/seed")
  seedOffres() {
    return this.entreprisesService.seedDefaultCatalog().then(() =>
      this.entreprisesService.listOffresAdmin(),
    );
  }

  @Patch("offres-entreprises/:id")
  updateOffre(
    @Param("id") id: string,
    @Body()
    body: {
      code?: string;
      name?: string;
      tag?: string;
      featured?: boolean;
      price?: number | null;
      unit?: string;
      description?: string;
      cta?: string;
      included?: string[] | string;
      conditions?: string[] | string;
      advantages?: string[] | string;
      actif?: boolean;
      ordre?: number;
    },
  ) {
    return this.entreprisesService.updateOffreAdmin(id, body);
  }

  @Get("souscriptions-entreprises")
  listSouscriptions(@Query("statut") statut?: string) {
    return this.entreprisesService.listSouscriptionsAdmin(statut);
  }

  @Get("souscriptions-entreprises/:id")
  getSouscription(@Param("id") id: string) {
    return this.entreprisesService.getSouscriptionAdmin(id);
  }

  @Patch("souscriptions-entreprises/:id")
  async updateSouscription(
    @Param("id") id: string,
    @Body()
    body: {
      statut?: string;
      activer?: boolean;
      motifAdmin?: string;
      email?: string;
      telephone?: string;
      representant?: string;
      fonction?: string;
    },
  ) {
    if (body.activer === true || body.statut === "ACTIVE") {
      if (body.email || body.telephone || body.representant || body.fonction) {
        await this.entreprisesService.updateSouscriptionContactAdmin(id, body);
      }
      return this.entreprisesService.activerSouscription(id);
    }

    const hasContactPatch =
      body.email !== undefined ||
      body.telephone !== undefined ||
      body.representant !== undefined ||
      body.fonction !== undefined;

    if (hasContactPatch) {
      await this.entreprisesService.updateSouscriptionContactAdmin(id, body);
    }

    const statut = body.statut as StatutSouscriptionEntreprise | undefined;
    if (statut) {
      const allowed: StatutSouscriptionEntreprise[] = [
        StatutSouscriptionEntreprise.RECUE,
        StatutSouscriptionEntreprise.EN_ETUDE,
        StatutSouscriptionEntreprise.DOCS_DEMANDES,
        StatutSouscriptionEntreprise.ACCEPTEE,
        StatutSouscriptionEntreprise.CONTRAT_ENVOYE,
        StatutSouscriptionEntreprise.CONTRAT_SIGNE,
        StatutSouscriptionEntreprise.ACTIVE,
        StatutSouscriptionEntreprise.REFUSEE,
      ];
      if (!allowed.includes(statut)) {
        throw new BadRequestException(
          "Statut invalide pour le parcours dossier / contrat.",
        );
      }
      return this.entreprisesService.updateSouscriptionStatut(
        id,
        statut,
        body.motifAdmin,
      );
    }

    if (hasContactPatch) {
      return this.entreprisesService.getSouscriptionAdmin(id);
    }

    throw new BadRequestException("Aucune modification fournie");
  }

  @Patch("souscriptions-entreprises/:id/documents/:type")
  reviewDocument(
    @Param("id") id: string,
    @Param("type") type: string,
    @Body() body: { statut?: string; motif?: string },
  ) {
    const docType = type as TypeDocumentSouscription;
    if (!Object.values(TypeDocumentSouscription).includes(docType)) {
      throw new BadRequestException("Type de document invalide");
    }
    const statut = body.statut as StatutDocumentSouscription | undefined;
    if (
      !statut ||
      !Object.values(StatutDocumentSouscription).includes(statut)
    ) {
      throw new BadRequestException("Statut document invalide");
    }
    return this.entreprisesService.reviewDocumentAdmin(id, docType, {
      statut,
      motif: body.motif,
    });
  }

  /** Offre sur devis : établit et envoie le devis au client. */
  @Post("souscriptions-entreprises/:id/devis")
  envoyerDevis(
    @Param("id") id: string,
    @Body()
    body: {
      montant?: number | string;
      dureeMois?: number | string | null;
      valideJusquau?: string | null;
      note?: string | null;
      url?: string | null;
    },
  ) {
    return this.entreprisesService.envoyerDevisAdmin(id, body || {});
  }

  /** Enregistre l'acceptation du devis obtenue hors ligne. */
  @Post("souscriptions-entreprises/:id/devis/accepter")
  accepterDevis(@Param("id") id: string) {
    return this.entreprisesService.accepterDevisAdmin(id);
  }

  @Patch("souscriptions-entreprises/:id/contrat")
  updateContratDraft(@Param("id") id: string) {
    return this.entreprisesService.updateContratDraftAdmin(id);
  }

  @Post("souscriptions-entreprises/:id/contrat")
  envoyerContrat(@Param("id") id: string) {
    return this.entreprisesService.envoyerContratAdmin(id);
  }

  @Get("entreprises-comptes")
  listEntreprises() {
    return this.entreprisesService.listEntreprisesAdmin();
  }

  @Get("entreprises-comptes/:id")
  getEntreprise(@Param("id") id: string) {
    return this.entreprisesService.getEntrepriseDetailAdmin(id);
  }

  @Patch("entreprises-comptes/:id")
  updateEntreprise(
    @Param("id") id: string,
    @Body()
    body: {
      nom?: string;
      secteur?: string;
      adresse?: string;
      telephone?: string;
      emailContact?: string;
      representant?: string;
      fonction?: string;
    },
  ) {
    return this.entreprisesService.updateEntrepriseAdmin(id, body);
  }

  @Patch("entreprises-comptes/:id/statut")
  updateEntrepriseStatut(
    @Param("id") id: string,
    @Body() body: { actif?: boolean; servicesSuspended?: boolean },
  ) {
    return this.entreprisesService.updateEntrepriseStatutAdmin(id, body);
  }

  @Get("entreprises-demandes")
  listDemandes() {
    return this.entreprisesService.listDemandesAdmin();
  }

  @Get("entreprises-demandes/:id")
  getDemande(@Param("id") id: string) {
    return this.entreprisesService.getDemandeAdmin(id);
  }

  @Patch("entreprises-demandes/:id")
  updateDemande(
    @Param("id") id: string,
    @Body()
    body: {
      statut?: StatutEntrepriseDemande;
      superviseurNom?: string | null;
      superviseurId?: string | null;
      prestataireNom?: string | null;
      prestataireId?: string | null;
      prestataireInterneId?: string | null;
    },
  ) {
    if (
      body.statut !== undefined &&
      !Object.values(StatutEntrepriseDemande).includes(body.statut)
    ) {
      throw new BadRequestException("Statut invalide");
    }
    if (
      body.statut === undefined &&
      body.superviseurNom === undefined &&
      body.superviseurId === undefined &&
      body.prestataireNom === undefined &&
      body.prestataireId === undefined &&
      body.prestataireInterneId === undefined
    ) {
      throw new BadRequestException("Aucune modification");
    }
    return this.entreprisesService.updateDemandeAdmin(id, body);
  }
}
