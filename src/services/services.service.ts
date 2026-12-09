import { BadRequestException, Injectable } from "@nestjs/common";
import {
  Prisma,
  ServiceAudience,
} from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { hourlyTarifFromServiceCatalog } from "../prestations/service-catalog-tarif.util.js";

export interface ServiceDto {
  id: string;
  libelle: string;
  slug: string;
  icone: string | null;
  tarif: number | null;
  audience: ServiceAudience;
}

export interface ServicePrestationDto {
  id: string;
  libelle: string;
}

const catalogueLocales = new Set(["fr", "en", "ar", "es", "pt"]);

function normalizeCatalogueLocale(raw?: string): string {
  const code = (raw ?? "").trim().toLowerCase().split("-")[0];
  return catalogueLocales.has(code) ? code : "fr";
}

const serviceSelect = {
  id: true,
  libelle: true,
  slug: true,
  icone: true,
  tarifs: true,
  audience: true,
} as const;

@Injectable()
export class ServicesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Filtre d’audience :
   * - domestique (défaut) → DOMESTIQUE + LES_DEUX (app particuliers)
   * - professionnel → PROFESSIONNEL + LES_DEUX (espace entreprise)
   * - all → tous les métiers actifs
   */
  private audienceWhere(
    audienceRaw?: string,
  ): Prisma.ServiceWhereInput["audience"] | undefined {
    const key = String(audienceRaw || "domestique")
      .trim()
      .toLowerCase();
    if (key === "all" || key === "tous") return undefined;
    if (
      key === "professionnel" ||
      key === "pro" ||
      key === "entreprise" ||
      key === "b2b"
    ) {
      return {
        in: [ServiceAudience.PROFESSIONNEL, ServiceAudience.LES_DEUX],
      };
    }
    if (
      key === "domestique" ||
      key === "particulier" ||
      key === "b2c" ||
      key === "dom"
    ) {
      return {
        in: [ServiceAudience.DOMESTIQUE, ServiceAudience.LES_DEUX],
      };
    }
    throw new BadRequestException(
      "Paramètre audience invalide (domestique | professionnel | all).",
    );
  }

  /**
   * Liste des catégories de services actives (pour formulaire "Demander un service").
   */
  async findAll(audience?: string): Promise<ServiceDto[]> {
    const audienceFilter = this.audienceWhere(audience);
    const rows = await this.prisma.service.findMany({
      where: {
        actif: true,
        ...(audienceFilter ? { audience: audienceFilter } : {}),
      },
      orderBy: { libelle: "asc" },
      select: serviceSelect,
    });
    return rows.map((row) => this.toDto(row));
  }

  /**
   * Services actifs les plus demandés (nombre de prestations).
   * Sans aucune demande, renvoie simplement les services actifs.
   */
  async findPopular(audience?: string): Promise<ServiceDto[]> {
    const audienceFilter = this.audienceWhere(audience);
    const rows = await this.prisma.prestataireService.findMany({
      where: {
        service: {
          actif: true,
          ...(audienceFilter ? { audience: audienceFilter } : {}),
        },
      },
      select: {
        service: { select: serviceSelect },
        _count: { select: { prestations: true } },
      },
    });
    const totals = new Map<string, { service: ServiceDto; count: number }>();
    for (const row of rows) {
      const service = this.toDto(row.service);
      const current = totals.get(service.id);
      if (current) {
        current.count += row._count.prestations;
      } else {
        totals.set(service.id, {
          service,
          count: row._count.prestations,
        });
      }
    }
    const demanded = [...totals.values()]
      .filter((entry) => entry.count > 0)
      .sort(
        (a, b) =>
          b.count - a.count ||
          a.service.libelle.localeCompare(b.service.libelle, "fr"),
      )
      .map((entry) => entry.service);
    if (demanded.length === 0) return this.findAll(audience);
    return demanded;
  }

  /** Tâches du métier. Le catalogue du service prime sur les offres des prestataires. */
  async findPrestations(
    serviceId: string,
    lang?: string,
  ): Promise<ServicePrestationDto[]> {
    const locale = normalizeCatalogueLocale(lang);
    const catalogue = await this.prisma.cataloguePrestation.findMany({
      where: { serviceId, actif: true, service: { actif: true } },
      select: {
        id: true,
        libelle: true,
        traductions: {
          where: { locale },
          select: { libelle: true },
          take: 1,
        },
      },
      orderBy: [{ ordre: "asc" }, { libelle: "asc" }],
    });
    const fromCatalogue = catalogue
      .map((row) => ({
        id: row.id,
        libelle: (row.traductions[0]?.libelle ?? row.libelle).trim(),
      }))
      .filter((row) => row.libelle.length > 0);
    if (fromCatalogue.length > 0) return fromCatalogue;

    const offres = await this.prisma.offrePrestation.findMany({
      where: {
        actif: true,
        prestataireService: {
          serviceId,
          actif: true,
          service: { actif: true },
        },
      },
      select: { libelle: true },
      orderBy: [{ ordre: "asc" }, { libelle: "asc" }],
    });
    const seen = new Set<string>();
    const result: ServicePrestationDto[] = [];
    for (const offre of offres) {
      const libelle = offre.libelle.trim();
      if (!libelle) continue;
      const key = libelle.toLocaleLowerCase("fr");
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ id: "", libelle });
    }
    return result;
  }

  private toDto(row: {
    id: string;
    libelle: string;
    slug: string;
    icone: string | null;
    tarifs: string | null;
    audience: ServiceAudience;
  }): ServiceDto {
    return {
      id: row.id,
      libelle: row.libelle,
      slug: row.slug,
      icone: row.icone,
      tarif: hourlyTarifFromServiceCatalog(row.tarifs),
      audience: row.audience,
    };
  }
}
