import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  formatAvisPublicAvatar,
  formatAvisPublicNom,
} from "./avis-display.util.js";
import { resolveHourlyTarifForPrestation } from "../prestations/service-catalog-tarif.util.js";
import {
  StatutDocument,
  StatutPrestation,
  StatutVerificationPrestataire,
} from "../../generated/prisma/client.js";
import { CreatePrestatairePhotoDto } from "./dto/create-photo.dto.js";
import { GeocodingService } from "../geocoding/geocoding.service.js";
import { UpdateMePrestataireDto } from "./dto/update-me.dto.js";
import { UpsertOffrePrestationDto } from "./dto/upsert-offre-prestation.dto.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { YasSmsService } from "../sms/yas-sms.service.js";
import { AbonnementsService } from "../abonnements/abonnements.service.js";
import { PRESTATAIRE_TYPE_DOCUMENTS_CATALOG } from "./type-documents.catalog.js";
import { collapseDuplicateNameTokens } from "../common/display-name.util.js";

const RAYON_METRES = 500;
const NOTE_MAX = 5;
const NOTE_MIN = 2; // seulement les prestataires avec note moyenne >= 2
/** Nombre max. de prestataires renvoyés quand on tombe sur le palier « plus proches ». */
const FAVORIS_PLUS_PROCHES_LIMIT = 20;

/** Distance en mètres entre deux points (formule de Haversine) */
function haversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6371000; // Rayon de la Terre en mètres
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function toNumber(d: unknown): number | null {
  if (d == null) return null;
  return Number(d);
}

/** Début et fin de la semaine en cours (lundi 00:00 -> dimanche 23:59:59) */
function getCurrentWeekBounds(): { debut: Date; fin: Date } {
  const now = new Date();
  const jour = now.getDay();
  // dimanche=0, lundi=1... samedi=6
  const decalageLundi = jour === 0 ? -6 : 1 - jour;
  const lundi = new Date(now);
  lundi.setDate(now.getDate() + decalageLundi);
  lundi.setHours(0, 0, 0, 0);
  const dimanche = new Date(lundi);
  dimanche.setDate(lundi.getDate() + 6);
  dimanche.setHours(23, 59, 59, 999);
  return { debut: lundi, fin: dimanche };
}

@Injectable()
export class PrestatairesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly geocodingService: GeocodingService,
    private readonly notifications: NotificationsService,
    private readonly sms: YasSmsService,
    private readonly abonnements: AbonnementsService,
  ) {}

  /**
   * Favoris « semaine » + repli progressif :
   * 1) Prestataires ayant eu une prestation terminée cette semaine, vérifiés, note >= 2, tri par note.
   * 2) Sinon, prestataires géolocalisés avec note moyenne >= 3, tri par note.
   * 3) Sinon, prestataires vérifiés les plus proches (sans filtre de note), tri par distance.
   *
   * Réponse : `{ listeProximite, prestataires }` (`listeProximite` true uniquement pour le palier 3).
   */
  /** Favoris publics (invité) : lat/lng obligatoires. */
  async getPrestatairesFavorisPublic(lat?: number, lng?: number) {
    const userLat = toNumber(lat);
    const userLng = toNumber(lng);
    if (userLat == null || userLng == null) {
      throw new BadRequestException(
        "Les coordonnées lat et lng sont requises pour afficher les favoris",
      );
    }
    return this.buildPrestatairesFavorisPayload(userLat, userLng);
  }

  async getPrestatairesFavoris(userId: string, lat?: number, lng?: number) {
    const coords = await this.resolveParticulierFavorisCoords(userId, lat, lng);
    if (coords == null) {
      return { listeProximite: false, prestataires: [] };
    }
    return this.buildPrestatairesFavorisPayload(coords.lat, coords.lng);
  }

  private async resolveParticulierFavorisCoords(
    userId: string,
    lat?: number,
    lng?: number,
  ): Promise<{ lat: number; lng: number } | null> {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId },
      select: { latitude: true, longitude: true, adresse: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    let userLat = toNumber(particulier.latitude);
    let userLng = toNumber(particulier.longitude);
    if (lat != null && lng != null) {
      userLat = lat;
      userLng = lng;
    }

    if (userLat == null || userLng == null) {
      const addr = particulier.adresse?.trim();
      if (addr && addr.length >= 3) {
        try {
          const geo = await this.geocodingService.geocodeWithFallbacks(addr);
          if (geo) {
            userLat = geo.lat;
            userLng = geo.lng;
            void this.prisma.particulier
              .update({
                where: { userId },
                data: { latitude: geo.lat, longitude: geo.lng },
              })
              .catch(() => {});
          }
        } catch {
          // adresse invalide ou service de géocodage indisponible
        }
      }
    }

    if (userLat == null || userLng == null) {
      return null;
    }
    return { lat: userLat, lng: userLng };
  }

  private async buildPrestatairesFavorisPayload(
    userLat: number,
    userLng: number,
  ) {
    const { debut, fin } = getCurrentWeekBounds();

    // Prestataires ayant eu au moins une prestation terminée cette semaine
    const prestationsCetteSemaine = await this.prisma.prestation.findMany({
      where: {
        statut: StatutPrestation.TERMINEE,
        completedAt: { gte: debut, lte: fin },
      },
      select: { prestataireId: true },
    });
    const prestataireIds = [
      ...new Set(prestationsCetteSemaine.map((p) => p.prestataireId)),
    ];

    let avecNoteEtDistance: {
      prestataire: any;
      noteMoyenne: number;
      nbAvis: number;
      distanceMetres: number;
    }[] = [];

    /** Si true, la liste est déjà triée par distance (palier « plus proches »). */
    let listeProximite = false;

    if (prestataireIds.length > 0) {
      const prestatairesSemaine = await this.prisma.prestataire.findMany({
        where: {
          id: { in: prestataireIds },
          actif: true,
          disponible: true,
          statutVerification: StatutVerificationPrestataire.VERIFIE,
          latitude: { not: null },
          longitude: { not: null },
        },
        include: {
          avis: { select: { note: true } },
          servicesProposes: {
            where: { actif: true },
            include: {
              service: true,
              offres: {
                where: { actif: true },
                orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
              },
            },
          },
        },
      });

      avecNoteEtDistance = prestatairesSemaine
        .map((p) => {
          const plat = toNumber(p.latitude);
          const plng = toNumber(p.longitude);
          if (plat == null || plng == null) return null;
          const distance = haversineDistance(userLat, userLng, plat, plng);
          const notes = p.avis.map((a) => a.note);
          const noteMoyenne =
            notes.length > 0
              ? notes.reduce((s, n) => s + n, 0) / notes.length
              : 0;
          if (noteMoyenne < NOTE_MIN) return null;
          return {
            prestataire: p,
            noteMoyenne,
            nbAvis: notes.length,
            distanceMetres: Math.round(distance),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x != null);
    }

    // Fallback : si aucun favori de la semaine,
    // on retourne les mieux notés (>= 3 étoiles) dans le rayon.
    if (avecNoteEtDistance.length === 0) {
      const tousPrestataires = await this.prisma.prestataire.findMany({
        where: {
          actif: true,
          disponible: true,
          statutVerification: StatutVerificationPrestataire.VERIFIE,
          latitude: { not: null },
          longitude: { not: null },
        },
        include: {
          avis: { select: { note: true } },
          servicesProposes: {
            where: { actif: true },
            include: {
              service: true,
              offres: {
                where: { actif: true },
                orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
              },
            },
          },
        },
      });

      avecNoteEtDistance = tousPrestataires
        .map((p) => {
          const plat = toNumber(p.latitude);
          const plng = toNumber(p.longitude);
          if (plat == null || plng == null) return null;
          const distance = haversineDistance(userLat, userLng, plat, plng);
          const notes = p.avis.map((a) => a.note);
          const noteMoyenne =
            notes.length > 0
              ? notes.reduce((s, n) => s + n, 0) / notes.length
              : 0;
          if (noteMoyenne < 3) return null; // seulement 5, 4, 3 étoiles
          return {
            prestataire: p,
            noteMoyenne,
            nbAvis: notes.length,
            distanceMetres: Math.round(distance),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x != null);
    }

    // Fallback 3 : prestataires vérifiés les plus proches (sans filtre de note),
    // pour ne pas laisser l’écran favoris vide.
    if (avecNoteEtDistance.length === 0) {
      const proches = await this.prisma.prestataire.findMany({
        where: {
          actif: true,
          disponible: true,
          statutVerification: StatutVerificationPrestataire.VERIFIE,
          latitude: { not: null },
          longitude: { not: null },
        },
        include: {
          avis: { select: { note: true } },
          servicesProposes: {
            where: { actif: true },
            include: {
              service: true,
              offres: {
                where: { actif: true },
                orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
              },
            },
          },
        },
      });

      const parDistance = proches
        .map((p) => {
          const plat = toNumber(p.latitude);
          const plng = toNumber(p.longitude);
          if (plat == null || plng == null) return null;
          const distance = haversineDistance(userLat, userLng, plat, plng);
          const notes = p.avis.map((a) => a.note);
          const noteMoyenne =
            notes.length > 0
              ? notes.reduce((s, n) => s + n, 0) / notes.length
              : 0;
          return {
            prestataire: p,
            noteMoyenne,
            nbAvis: notes.length,
            distanceMetres: Math.round(distance),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x != null)
        .sort((a, b) => a.distanceMetres - b.distanceMetres)
        .slice(0, FAVORIS_PLUS_PROCHES_LIMIT);

      if (parDistance.length > 0) {
        listeProximite = true;
        avecNoteEtDistance = parDistance;
      }
    }

    const ordonnes = listeProximite
      ? avecNoteEtDistance
      : [...avecNoteEtDistance].sort((a, b) => b.noteMoyenne - a.noteMoyenne);

    const prestataires = ordonnes.map(
      ({ prestataire, noteMoyenne, nbAvis, distanceMetres }) => ({
        id: prestataire.id,
        nom: collapseDuplicateNameTokens(prestataire.nom),
        adresse: prestataire.adresse,
        telephone: prestataire.telephone,
        bio: prestataire.bio,
        anneesExperience: prestataire.anneesExperience ?? null,
        avatarUrl: prestataire.avatarUrl,
        zoneIntervention: prestataire.zoneIntervention,
        statutVerification: prestataire.statutVerification,
        noteMoyenne: Math.round(noteMoyenne * 10) / 10,
        noteSur: NOTE_MAX,
        nbAvis,
        distanceMetres,
        latitude:
          prestataire.latitude != null ? Number(prestataire.latitude) : null,
        longitude:
          prestataire.longitude != null ? Number(prestataire.longitude) : null,
        services: Array.isArray(prestataire.servicesProposes)
          ? prestataire.servicesProposes.map((ps: any) => ({
              id: ps.service?.id,
              prestataireServiceId: ps.id,
              libelle: ps.service?.libelle,
              slug: ps.service?.slug,
              icone: ps.service?.icone ?? null,
              tarifHoraire: resolveHourlyTarifForPrestation(ps),
              prixDeplacement:
                ps.prixDeplacement != null ? Number(ps.prixDeplacement) : null,
              description: ps.description ?? null,
              prestations: Array.isArray(ps.offres)
                ? ps.offres.map((offre: any) => ({
                    id: offre.id,
                    cataloguePrestationId: offre.cataloguePrestationId ?? null,
                    libelle: offre.libelle,
                    description: offre.description ?? null,
                    prix: offre.prix != null ? Number(offre.prix) : null,
                  }))
                : [],
            }))
          : [],
      }),
    );

    return { listeProximite, prestataires };
  }

  /**
   * Prestataires ayant reçu une demande, du plus récent au plus ancien.
   * Sert de repli quand aucun favori noté n'est disponible.
   */
  async getPrestatairesRecemmentDemandes(limit = 12) {
    const demandes = await this.prisma.prestation.findMany({
      orderBy: { createdAt: "desc" },
      select: { prestataireId: true },
      take: 80,
    });
    const ids: string[] = [];
    for (const demande of demandes) {
      if (ids.includes(demande.prestataireId)) continue;
      ids.push(demande.prestataireId);
      if (ids.length >= limit) break;
    }
    if (ids.length === 0) return { prestataires: [] };

    const rows = await this.prisma.prestataire.findMany({
      where: { id: { in: ids }, actif: true, disponible: true },
      include: {
        avis: { select: { note: true } },
        servicesProposes: {
          where: { actif: true },
          include: {
            service: true,
            offres: {
              where: { actif: true },
              orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
            },
          },
        },
      },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const prestataires = ids
      .map((id) => byId.get(id))
      .filter((row): row is NonNullable<typeof row> => row != null)
      .map((prestataire) => {
        const notes = prestataire.avis.map((avis) => avis.note);
        const noteMoyenne =
          notes.length > 0
            ? notes.reduce((sum, note) => sum + note, 0) / notes.length
            : 0;
        return {
          id: prestataire.id,
          nom: collapseDuplicateNameTokens(prestataire.nom),
          adresse: prestataire.adresse,
          telephone: prestataire.telephone,
          bio: prestataire.bio,
          anneesExperience: prestataire.anneesExperience ?? null,
          avatarUrl: prestataire.avatarUrl,
          zoneIntervention: prestataire.zoneIntervention,
          statutVerification: prestataire.statutVerification,
          noteMoyenne: Math.round(noteMoyenne * 10) / 10,
          noteSur: NOTE_MAX,
          nbAvis: notes.length,
          distanceMetres: 0,
          latitude:
            prestataire.latitude != null ? Number(prestataire.latitude) : null,
          longitude:
            prestataire.longitude != null
              ? Number(prestataire.longitude)
              : null,
          services: prestataire.servicesProposes.map((ps) => ({
            id: ps.service?.id,
            prestataireServiceId: ps.id,
            libelle: ps.service?.libelle,
            slug: ps.service?.slug,
            icone: ps.service?.icone ?? null,
            tarifHoraire: resolveHourlyTarifForPrestation(ps),
            prixDeplacement:
              ps.prixDeplacement != null ? Number(ps.prixDeplacement) : null,
            description: ps.description ?? null,
            prestations: ps.offres.map((offre) => ({
              id: offre.id,
              libelle: offre.libelle,
              description: offre.description ?? null,
              prix: offre.prix != null ? Number(offre.prix) : null,
            })),
          })),
        };
      });
    return { prestataires };
  }

  /**
   * Crée ou met à jour un avis d'un particulier sur un prestataire.
   * Un particulier ne peut donner qu'un seul avis par prestataire (mise à jour si déjà existant).
   */
  async createOrUpdateAvis(
    userId: string,
    prestataireId: string,
    note: number,
    commentaire?: string,
  ) {
    const particulier = await this.prisma.particulier.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!particulier) {
      throw new BadRequestException("Profil particulier introuvable");
    }

    const prestataire = await this.prisma.prestataire.findUnique({
      where: { id: prestataireId },
    });
    if (!prestataire) {
      throw new BadRequestException("Prestataire introuvable");
    }

    const existing = await this.prisma.avisPrestataire.findFirst({
      where: {
        particulierId: particulier.id,
        prestataireId,
        prestationId: null,
      },
    });

    const avis = existing
      ? await this.prisma.avisPrestataire.update({
          where: { id: existing.id },
          data: {
            note,
            commentaire: commentaire ?? undefined,
          },
        })
      : await this.prisma.avisPrestataire.create({
          data: {
            particulierId: particulier.id,
            prestataireId,
            note,
            commentaire: commentaire ?? null,
          },
        });

    return avis;
  }

  /**
   * Recherche de prestataires par service, fourchette de tarif et optionnellement par date (planifier).
   * Si les filtres ne renvoient aucun résultat, une seconde recherche est faite avec les seuls critères
   * de base (actif, vérifié, géolocalisé) — le tri par proximité / note reste inchangé.
   * Retourne le même format que getPrestatairesFavoris (note, distance si position disponible).
   */
  /** Recherche publique (invité) : lat/lng obligatoires. */
  async searchPublic(
    lat?: number,
    lng?: number,
    serviceId?: string,
    tarifMin?: number,
    tarifMax?: number,
    date?: string,
  ) {
    const userLat = toNumber(lat);
    const userLng = toNumber(lng);
    if (userLat == null || userLng == null) {
      throw new BadRequestException(
        "Les coordonnées lat et lng sont requises pour lancer une recherche",
      );
    }
    return this.buildPrestatairesSearchPayload(
      userLat,
      userLng,
      serviceId,
      tarifMin,
      tarifMax,
      date,
    );
  }

  async search(
    userId: string,
    serviceId?: string,
    tarifMin?: number,
    tarifMax?: number,
    date?: string,
    lat?: number,
    lng?: number,
  ) {
    const coords = await this.resolveParticulierFavorisCoords(userId, lat, lng);
    if (coords == null) {
      throw new BadRequestException(
        "Renseignez une adresse complète dans votre profil, ou activez la localisation pour lancer une recherche.",
      );
    }
    return this.buildPrestatairesSearchPayload(
      coords.lat,
      coords.lng,
      serviceId,
      tarifMin,
      tarifMax,
      date,
    );
  }

  private async buildPrestatairesSearchPayload(
    userLat: number,
    userLng: number,
    serviceId?: string,
    tarifMin?: number,
    tarifMax?: number,
    date?: string,
  ) {
    const tarifFilter =
      tarifMin != null && tarifMax != null
        ? { gte: tarifMin, lte: tarifMax }
        : tarifMin != null
          ? { gte: tarifMin }
          : tarifMax != null
            ? { lte: tarifMax }
            : undefined;

    const hasTarif = tarifMin != null || tarifMax != null;
    const hasService = !!serviceId && serviceId.trim() !== "";
    const hasDateFilter = date != null && String(date).trim() !== "";
    const hadFilters = hasService || hasTarif || hasDateFilter;

    const baseWhere: Record<string, unknown> = {
      actif: true,
      disponible: true,
      statutVerification: StatutVerificationPrestataire.VERIFIE,
      latitude: { not: null },
      longitude: { not: null },
    };

    const include = {
      avis: { select: { note: true } },
      servicesProposes: {
        where: { actif: true },
        include: {
              service: true,
              offres: {
                where: { actif: true },
                orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
              },
            },
      },
    };

    let where: Record<string, unknown> = { ...baseWhere };

    if (hasService || hasTarif) {
      const serviceFilter: Record<string, unknown> = { actif: true };
      if (hasService) {
        serviceFilter.serviceId = serviceId;
      }
      if (tarifFilter) {
        serviceFilter.offres = { some: { actif: true, prix: tarifFilter } };
      }
      where = {
        ...baseWhere,
        servicesProposes: { some: serviceFilter },
      };
    }

    let prestataires = await this.prisma.prestataire.findMany({
      where: where as any,
      include,
    });

    if (prestataires.length === 0 && hadFilters) {
      prestataires = await this.prisma.prestataire.findMany({
        where: baseWhere as any,
        include,
      });
    }

    const avecNoteEtDistance = prestataires.map((p) => {
      const notes = p.avis.map((a) => a.note);
      const noteMoyenne =
        notes.length > 0 ? notes.reduce((s, n) => s + n, 0) / notes.length : 0;

      // Distance par rapport à la position de référence (profil particulier)
      let distanceMetres = Number.MAX_SAFE_INTEGER;
      const plat = toNumber(p.latitude);
      const plng = toNumber(p.longitude);
      if (plat != null && plng != null) {
        distanceMetres = Math.round(
          haversineDistance(userLat, userLng, plat, plng),
        );
      }
      return {
        prestataire: p,
        noteMoyenne,
        nbAvis: notes.length,
        distanceMetres,
      };
    });

    const ordonnes = avecNoteEtDistance.sort((a, b) => {
      // D'abord les plus proches de l'adresse de référence,
      // puis à note égale, les mieux notés.
      const distDiff = a.distanceMetres - b.distanceMetres;
      if (distDiff !== 0) return distDiff;
      return b.noteMoyenne - a.noteMoyenne;
    });

    const ids = ordonnes.map(({ prestataire }) => prestataire.id);
    const missionRows =
      ids.length === 0
        ? []
        : await this.prisma.prestation.groupBy({
            by: ["prestataireId"],
            where: {
              prestataireId: { in: ids },
              statut: {
                in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE],
              },
            },
            _count: { _all: true },
          });
    const missionsById = new Map(
      missionRows.map((row) => [row.prestataireId, row._count._all]),
    );

    return ordonnes.map(
      ({ prestataire, noteMoyenne, nbAvis, distanceMetres }) => ({
        id: prestataire.id,
        nom: collapseDuplicateNameTokens(prestataire.nom),
        adresse: prestataire.adresse,
        telephone: prestataire.telephone,
        bio: prestataire.bio,
        anneesExperience: prestataire.anneesExperience ?? null,
        avatarUrl: prestataire.avatarUrl,
        zoneIntervention: prestataire.zoneIntervention,
        statutVerification: prestataire.statutVerification,
        noteMoyenne: Math.round(noteMoyenne * 10) / 10,
        noteSur: NOTE_MAX,
        nbAvis,
        nbMissions: missionsById.get(prestataire.id) ?? 0,
        distanceMetres,
        latitude:
          prestataire.latitude != null ? Number(prestataire.latitude) : null,
        longitude:
          prestataire.longitude != null ? Number(prestataire.longitude) : null,
        services: Array.isArray(prestataire.servicesProposes)
          ? prestataire.servicesProposes.map((ps: any) => ({
              id: ps.service?.id,
              prestataireServiceId: ps.id,
              libelle: ps.service?.libelle,
              slug: ps.service?.slug,
              icone: ps.service?.icone ?? null,
              tarifHoraire: resolveHourlyTarifForPrestation(ps),
              prixDeplacement:
                ps.prixDeplacement != null ? Number(ps.prixDeplacement) : null,
              description: ps.description ?? null,
              prestations: Array.isArray(ps.offres)
                ? ps.offres.map((offre: any) => ({
                    id: offre.id,
                    cataloguePrestationId: offre.cataloguePrestationId ?? null,
                    libelle: offre.libelle,
                    description: offre.description ?? null,
                    prix: offre.prix != null ? Number(offre.prix) : null,
                  }))
                : [],
            }))
          : [],
      }),
    );
  }

  /**
   * Stats affichées sur l'accueil prestataire.
   */
  async getPrestationStats(prestataireUserId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId: prestataireUserId },
      select: { id: true, actif: true, disponible: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const startOfWeek = this._startOfWeek(new Date());

    const [
      enAttente,
      terminee,
      acceptee,
      enCours,
      refusee,
      avisAgg,
      semaineRows,
    ] = await Promise.all([
      this.prisma.prestation.count({
        where: {
          prestataireId: prestataire.id,
          statut: StatutPrestation.EN_ATTENTE,
        },
      }),
      this.prisma.prestation.count({
        where: {
          prestataireId: prestataire.id,
          statut: { in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE] },
        },
      }),
      this.prisma.prestation.count({
        where: {
          prestataireId: prestataire.id,
          statut: StatutPrestation.ACCEPTEE,
        },
      }),
      this.prisma.prestation.count({
        where: {
          prestataireId: prestataire.id,
          statut: StatutPrestation.EN_COURS,
        },
      }),
      this.prisma.prestation.count({
        where: {
          prestataireId: prestataire.id,
          statut: StatutPrestation.REFUSEE,
        },
      }),
      this.prisma.avisPrestataire.aggregate({
        where: { prestataireId: prestataire.id },
        _avg: { note: true },
        _count: { _all: true },
      }),
      this.prisma.prestation.findMany({
        where: {
          prestataireId: prestataire.id,
          statut: { in: [StatutPrestation.TERMINEE, StatutPrestation.PAYEE] },
          OR: [
            { completedAt: { gte: startOfWeek } },
            {
              completedAt: null,
              updatedAt: { gte: startOfWeek },
            },
          ],
        },
        select: {
          completedAt: true,
          updatedAt: true,
          budget: true,
          lignes: { select: { prix: true } },
        },
      }),
    ]);

    const acceptedFlow = acceptee + enCours + terminee;
    const decided = acceptedFlow + refusee;
    const tauxAcceptation =
      decided > 0 ? Math.round((acceptedFlow / decided) * 100) : null;

    const missionsParJour = [0, 0, 0, 0, 0, 0, 0];
    let gainsSemaineFcfa = 0;
    for (const row of semaineRows) {
      const when = row.completedAt ?? row.updatedAt;
      const dayIndex = this._weekdayIndexMon0(when);
      if (dayIndex >= 0 && dayIndex < 7) {
        missionsParJour[dayIndex] += 1;
      }
      const fromLignes = row.lignes.reduce(
        (sum, ligne) => sum + (ligne.prix != null ? Number(ligne.prix) : 0),
        0,
      );
      if (fromLignes > 0) {
        gainsSemaineFcfa += fromLignes;
      } else if (row.budget != null) {
        gainsSemaineFcfa += Number(row.budget);
      }
    }

    const noteMoyenne =
      avisAgg._count._all > 0 && avisAgg._avg.note != null
        ? Math.round(Number(avisAgg._avg.note) * 10) / 10
        : null;

    return {
      enAttente,
      terminee,
      missions: terminee,
      noteMoyenne,
      nbAvis: avisAgg._count._all,
      tauxAcceptation,
      actif: prestataire.actif,
      disponible: prestataire.disponible,
      gainsSemaineFcfa: Math.round(gainsSemaineFcfa),
      missionsParJour,
    };
  }

  /** Lundi 00:00 local. */
  private _startOfWeek(now: Date): Date {
    const d = new Date(now);
    const day = d.getDay(); // 0=dimanche
    const diff = day === 0 ? -6 : 1 - day;
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() + diff);
    return d;
  }

  /** 0=lundi … 6=dimanche */
  private _weekdayIndexMon0(date: Date): number {
    const day = date.getDay();
    return day === 0 ? 6 : day - 1;
  }

  /**
   * Mise à jour du statut de vérification d'un prestataire (par un admin).
   * Envoie push + SMS pour suivre l'évolution du dossier.
   * Si VERIFIE : active le compte et attribue un abonnement gratuit s'il n'en a pas.
   */
  async updateStatutVerification(
    prestataireId: string,
    statut: StatutVerificationPrestataire,
    motifRefus?: string,
  ) {
    const prestataire = await this.prisma.prestataire.update({
      where: { id: prestataireId },
      data: {
        statutVerification: statut,
        ...(statut === StatutVerificationPrestataire.VERIFIE
          ? { actif: true }
          : {}),
      },
      select: {
        id: true,
        userId: true,
        telephone: true,
        statutVerification: true,
      },
    });

    if (statut === StatutVerificationPrestataire.VERIFIE) {
      await this.abonnements.grantEssaiGratuit(prestataire.userId);
    }

    await this.notifyVerificationStatusChange({
      prestataireId: prestataire.id,
      userId: prestataire.userId,
      telephone: prestataire.telephone,
      statut,
      motifRefus,
    });

    return {
      id: prestataire.id,
      statutVerification: prestataire.statutVerification,
    };
  }

  /**
   * Push + SMS d'évolution du dossier (EN_ATTENTE / VERIFIE / REFUSE).
   * Ne lève pas d'erreur si l'SMS échoue.
   */
  async notifyVerificationStatusChange(params: {
    prestataireId: string;
    userId: string;
    telephone?: string | null;
    statut: StatutVerificationPrestataire;
    motifRefus?: string;
    /** Doc partiellement validé alors que le dossier reste EN_ATTENTE. */
    documentProgress?: boolean;
  }) {
    const { prestataireId, userId, telephone, statut, motifRefus } = params;
    let title: string | null = null;
    let body: string | null = null;
    let type: string | undefined;
    let smsText: string | null = null;

    if (params.documentProgress) {
      title = "Document validé";
      body =
        "Un de vos documents a été validé. Votre dossier est toujours en cours de vérification.";
      type = "prestataire_document_valide";
      smsText =
        "Mille Services: un de vos documents a ete valide. Verification toujours en cours. Suivez l'app.";
    } else if (statut === StatutVerificationPrestataire.EN_ATTENTE) {
      title = "Dossier reçu";
      body =
        "Votre dossier a bien été reçu. La vérification est en cours. Suivez l'avancement dans l'application.";
      type = "prestataire_dossier_en_attente";
      smsText =
        "Mille Services: dossier recu. Verification en cours. Suivez l'avancement dans l'application.";
    } else if (statut === StatutVerificationPrestataire.VERIFIE) {
      title = "Profil vérifié";
      body =
        "Vos documents ont été validés. Votre profil est maintenant visible dans les recherches.";
      type = "prestataire_documents_valides";
      smsText =
        "Mille Services: vos documents sont valides. Votre profil est maintenant visible.";
    } else if (statut === StatutVerificationPrestataire.REFUSE) {
      title = "Profil refusé";
      body =
        motifRefus && motifRefus.trim().length > 0
          ? motifRefus
          : "Vos documents n'ont pas été validés. Merci de vérifier les informations envoyées et de les soumettre à nouveau.";
      type = "prestataire_documents_refuses";
      smsText =
        "Mille Services: dossier refuse. Ouvrez l'application pour corriger et renvoyer vos documents.";
    }

    if (title) {
      await this.notifications.sendToUser(userId, {
        title,
        body: body ?? undefined,
        type,
        data: { prestataireId },
      });
    }
    if (smsText) {
      await this.sms.send(telephone, smsText);
    }
  }

  /**
   * Permet au prestataire connecté de renvoyer/mettre à jour ses documents.
   * - Met à jour ou crée les PrestataireDocument correspondants
   * - Remet leur statut à EN_ATTENTE
   * - Passe le profil en EN_ATTENTE seulement lorsque les 4 documents sont présents
   */
  async updateMyDocuments(
    userId: string,
    documents: { typeCode: string; fichierUrl: string; nomFichier?: string }[],
  ) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        telephone: true,
        statutVerification: true,
      },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    await this.ensureTypeDocumentsExist();

    let upsertedCount = 0;
    for (const doc of documents) {
      const typeDoc = await this.prisma.typeDocument.findUnique({
        where: { code: doc.typeCode },
        select: { id: true },
      });
      if (!typeDoc) {
        // Type de document inconnu : on l'ignore silencieusement pour éviter de bloquer tout l'envoi.
        continue;
      }

      await this.prisma.prestataireDocument.upsert({
        where: {
          prestataireId_typeDocumentId: {
            prestataireId: prestataire.id,
            typeDocumentId: typeDoc.id,
          },
        },
        create: {
          prestataireId: prestataire.id,
          typeDocumentId: typeDoc.id,
          fichierUrl: doc.fichierUrl,
          nomFichier: doc.nomFichier ?? null,
          statut: StatutDocument.EN_ATTENTE,
        },
        update: {
          fichierUrl: doc.fichierUrl,
          nomFichier: doc.nomFichier ?? null,
          statut: StatutDocument.EN_ATTENTE,
          validePar: null,
          valideAt: null,
          motifRefus: null,
        },
      });
      upsertedCount += 1;
    }

    if (upsertedCount === 0) {
      throw new BadRequestException(
        "Aucun document valide n’a été envoyé. Vérifiez les types de documents.",
      );
    }

    const requiredDocsPresent =
      await this.prestataireHasRequiredValidationDocuments(prestataire.id);
    const previousStatus = prestataire.statutVerification;
    const nextStatus = requiredDocsPresent
      ? StatutVerificationPrestataire.EN_ATTENTE
      : StatutVerificationPrestataire.NON_VERIFIE;

    const updated = await this.prisma.prestataire.update({
      where: { id: prestataire.id },
      data: { statutVerification: nextStatus },
      select: { id: true, statutVerification: true },
    });

    if (
      nextStatus === StatutVerificationPrestataire.EN_ATTENTE &&
      previousStatus !== StatutVerificationPrestataire.EN_ATTENTE
    ) {
      await this.notifyVerificationStatusChange({
        prestataireId: prestataire.id,
        userId: prestataire.userId,
        telephone: prestataire.telephone,
        statut: StatutVerificationPrestataire.EN_ATTENTE,
      });
    }

    return {
      id: updated.id,
      statutVerification: updated.statutVerification,
    };
  }

  /** Documents obligatoires du catalogue (CNI recto + verso). */
  private async prestataireHasRequiredValidationDocuments(
    prestataireId: string,
  ): Promise<boolean> {
    const requiredCodes = PRESTATAIRE_TYPE_DOCUMENTS_CATALOG.filter(
      (item) => item.obligatoire,
    ).map((item) => item.code);
    const docs = await this.prisma.prestataireDocument.findMany({
      where: {
        prestataireId,
        fichierUrl: { not: "" },
        typeDocument: { code: { in: [...requiredCodes] }, actif: true },
      },
      select: {
        fichierUrl: true,
        typeDocument: { select: { code: true } },
      },
    });
    const present = new Set(
      docs
        .filter((d) => d.fichierUrl?.trim())
        .map((d) => d.typeDocument.code),
    );
    return requiredCodes.every((code) => present.has(code));
  }

  /** Catalogue types de documents (CNI, certificat de résidence, diplôme). */
  private async ensureTypeDocumentsExist() {
    const { syncPrestataireTypeDocuments } = await import(
      "./type-documents.catalog.js"
    );
    await syncPrestataireTypeDocuments(this.prisma);
  }

  /**
   * Retourne le statut de vérification du prestataire connecté
   * ainsi que le détail de chacun de ses documents (statut, motif, type, etc.).
   */
  async getMyVerificationStatus(userId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true, statutVerification: true, actif: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    const docs = await this.prisma.prestataireDocument.findMany({
      where: { prestataireId: prestataire.id },
      orderBy: [{ createdAt: "asc" }],
      include: {
        typeDocument: {
          select: {
            code: true,
            libelle: true,
            obligatoire: true,
          },
        },
      },
    });

    return {
      statutVerification: prestataire.statutVerification,
      actif: prestataire.actif,
      documents: docs.map((d) => ({
        id: d.id,
        typeCode: d.typeDocument.code,
        typeLibelle: d.typeDocument.libelle,
        obligatoire: d.typeDocument.obligatoire,
        statut: d.statut,
        motifRefus: d.motifRefus,
        fichierUrl: d.fichierUrl,
        nomFichier: d.nomFichier,
        updatedAt: d.updatedAt,
      })),
    };
  }

  /**
   * Retourne uniquement la liste des documents du prestataire connecté.
   */
  async getMyDocuments(userId: string) {
    const status = await this.getMyVerificationStatus(userId);
    return status.documents;
  }

  /**
   * Liste des photos du catalogue pour le prestataire connecté.
   */
  async getMyPhotos(userId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    return this.prisma.prestatairePhoto.findMany({
      where: { prestataireId: prestataire.id },
      orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
    });
  }

  /**
   * Ajoute une photo au catalogue du prestataire connecté.
   */
  async addPhoto(userId: string, dto: CreatePrestatairePhotoDto) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    const created = await this.prisma.prestatairePhoto.create({
      data: {
        prestataireId: prestataire.id,
        url: dto.url,
        titre: dto.titre ?? null,
        description: dto.description ?? null,
        ordre: dto.ordre ?? 0,
      },
    });
    return created;
  }

  /**
   * Liste des IDs des services actifs proposés par le prestataire connecté.
   */
  async getMyServiceIds(userId: string): Promise<{ serviceIds: string[] }> {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    const rows = await this.prisma.prestataireService.findMany({
      where: { prestataireId: prestataire.id, actif: true },
      select: { serviceId: true },
    });
    return {
      serviceIds: rows.map((r) => r.serviceId),
    };
  }

  /**
   * Photos du catalogue pour un prestataire donné (profil public).
   */
  async getPhotosByPrestataire(prestataireId: string) {
    return this.prisma.prestatairePhoto.findMany({
      where: { prestataireId },
      orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
    });
  }

  /**
   * Liste des avis clients pour un prestataire (nom du client, note, commentaire).
   */
  async getAvisByPrestataireId(prestataireId: string) {
    const rows = await this.prisma.avisPrestataire.findMany({
      where: { prestataireId },
      orderBy: { createdAt: "desc" },
      include: {
        particulier: { select: { nom: true, prenom: true, avatarUrl: true } },
      },
    });
    return rows.map((a) => ({
      id: a.id,
      nomClient: formatAvisPublicNom({
        prenom: a.particulier.prenom,
        nom: a.particulier.nom,
      }),
      note: a.note,
      commentaire: a.commentaire ?? null,
      anonyme: a.anonyme,
      avatarUrl: formatAvisPublicAvatar({
        avatarUrl: a.particulier.avatarUrl,
      }),
    }));
  }

  /**
   * Avis clients pour la page d’accueil (public) : récents, avec avatar.
   */
  async getAvisPublicLanding(limit = 80) {
    const rows = await this.prisma.avisPrestataire.findMany({
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        particulier: {
          select: { nom: true, prenom: true, avatarUrl: true },
        },
      },
    });
    return rows.map((a) => ({
      id: a.id,
      nomClient: formatAvisPublicNom({
        prenom: a.particulier.prenom,
        nom: a.particulier.nom,
      }),
      note: a.note,
      commentaire: a.commentaire ?? null,
      anonyme: a.anonyme,
      avatarUrl: formatAvisPublicAvatar({
        avatarUrl: a.particulier.avatarUrl,
      }),
    }));
  }

  /**
   * Met à jour les informations de base du prestataire connecté
   * (nom, téléphone, coordonnées GPS à partir de l'adresse, services proposés).
   */
  async updateMe(userId: string, dto: UpdateMePrestataireDto) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true, statutVerification: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }

    let lat =
      dto.latitude != null && !Number.isNaN(dto.latitude) ? dto.latitude : null;
    let lng =
      dto.longitude != null && !Number.isNaN(dto.longitude)
        ? dto.longitude
        : null;

    const adresse = dto.adresse?.trim();
    if ((lat == null || lng == null) && adresse && adresse.length >= 3) {
      try {
        const coords =
          await this.geocodingService.geocodeWithFallbacks(adresse);
        if (coords) {
          lat = coords.lat;
          lng = coords.lng;
        }
      } catch {
        // silencieux si géocodage échoue
      }
    }

    const data: Record<string, unknown> = {};
    if (dto.disponible !== undefined) {
      if (
        prestataire.statutVerification !==
        StatutVerificationPrestataire.VERIFIE
      ) {
        throw new BadRequestException(
          "Le profil doit être vérifié pour changer la disponibilité",
        );
      }
      data.disponible = dto.disponible;
    }
    if (dto.nom !== undefined) {
      const nom = dto.nom.trim();
      if (!nom) {
        throw new BadRequestException("Le nom ne peut pas être vide");
      }
      data.nom = nom;
    }
    if (dto.telephone !== undefined) {
      data.telephone = dto.telephone.trim();
    }
    if (dto.adresse !== undefined) {
      data.adresse = dto.adresse.trim().length > 0 ? dto.adresse.trim() : null;
    }
    if (dto.bio !== undefined) {
      const bio = dto.bio.trim();
      data.bio = bio.length > 0 ? bio : null;
    }
    if (dto.anneesExperience !== undefined) {
      const years = Number(dto.anneesExperience);
      if (!Number.isFinite(years) || years < 0 || years > 60) {
        throw new BadRequestException(
          "Le nombre d'années d'expérience doit être entre 0 et 60",
        );
      }
      data.anneesExperience = Math.round(years);
    }
    if (lat != null) {
      data.latitude = lat;
    }
    if (lng != null) {
      data.longitude = lng;
    }
    if (dto.avatarUrl !== undefined) {
      const raw = (dto.avatarUrl ?? "").trim();
      data.avatarUrl = raw.length > 0 ? raw : null;
    }

    if (Object.keys(data).length === 0 && dto.serviceIds === undefined) {
      throw new BadRequestException("Aucune donnée à mettre à jour");
    }

    const updated = Object.keys(data).length
      ? await this.prisma.prestataire.update({
          where: { id: prestataire.id },
          data,
        })
      : await this.prisma.prestataire.findUniqueOrThrow({
          where: { id: prestataire.id },
        });

    const serviceIdsRaw = dto.serviceIds;
    if (serviceIdsRaw !== undefined) {
      const serviceIds = serviceIdsRaw
        .filter((id) => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim());

      if (serviceIds.length > 0) {
        await Promise.all(
          serviceIds.map((serviceId) =>
            this.prisma.prestataireService.upsert({
              where: {
                prestataireId_serviceId: {
                  prestataireId: prestataire.id,
                  serviceId,
                },
              },
              create: {
                prestataireId: prestataire.id,
                serviceId,
                actif: true,
              },
              update: {
                actif: true,
              },
            }),
          ),
        );

        await this.prisma.prestataireService.updateMany({
          where: {
            prestataireId: prestataire.id,
            serviceId: { notIn: serviceIds },
          },
          data: { actif: false },
        });
      } else {
        // Si une liste vide est envoyée, désactiver tous les services
        await this.prisma.prestataireService.updateMany({
          where: { prestataireId: prestataire.id },
          data: { actif: false },
        });
      }
    }

    return {
      id: updated.id,
      nom: collapseDuplicateNameTokens(updated.nom),
      telephone: updated.telephone,
      adresse: updated.adresse,
      bio: updated.bio,
      anneesExperience: updated.anneesExperience ?? null,
      avatarUrl: updated.avatarUrl,
      latitude: updated.latitude != null ? Number(updated.latitude) : null,
      longitude: updated.longitude != null ? Number(updated.longitude) : null,
    };
  }

  /**
   * Services actifs du prestataire, avec toutes ses prestations (actives ou non).
   */
  async getMyCatalogue(userId: string) {
    const prestataire = await this.requirePrestataire(userId);
    const rows = await this.prisma.prestataireService.findMany({
      where: { prestataireId: prestataire.id, actif: true },
      include: {
        service: true,
        offres: {
          orderBy: [{ ordre: "asc" as const }, { createdAt: "asc" as const }],
        },
      },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((row) => ({
      id: row.service.id,
      prestataireServiceId: row.id,
      libelle: row.service.libelle,
      icone: row.service.icone ?? null,
      prixDeplacement:
        row.prixDeplacement != null ? Number(row.prixDeplacement) : null,
      prestations: row.offres.map((offre) => this.formatOffre(offre)),
    }));
  }

  async updatePrixDeplacement(
    userId: string,
    serviceId: string,
    prixDeplacement: number,
  ) {
    const prestataire = await this.requirePrestataire(userId);
    const link = await this.prisma.prestataireService.findFirst({
      where: {
        prestataireId: prestataire.id,
        serviceId,
        actif: true,
      },
    });
    if (!link) {
      throw new BadRequestException(
        "Activez d'abord ce service dans vos informations",
      );
    }
    const updated = await this.prisma.prestataireService.update({
      where: { id: link.id },
      data: { prixDeplacement },
      include: { service: true },
    });
    return {
      id: updated.service.id,
      prestataireServiceId: updated.id,
      libelle: updated.service.libelle,
      prixDeplacement:
        updated.prixDeplacement != null
          ? Number(updated.prixDeplacement)
          : null,
    };
  }

  async createOffre(
    userId: string,
    serviceId: string,
    dto: UpsertOffrePrestationDto,
  ) {
    const prestataire = await this.requirePrestataire(userId);
    const link = await this.prisma.prestataireService.findFirst({
      where: {
        prestataireId: prestataire.id,
        serviceId,
        actif: true,
      },
    });
    if (!link) {
      throw new BadRequestException(
        "Activez d'abord ce service dans vos informations",
      );
    }
    const cataloguePrestationId =
      dto.cataloguePrestationId?.trim() || undefined;
    if (cataloguePrestationId) {
      const catalogue = await this.prisma.cataloguePrestation.findFirst({
        where: {
          id: cataloguePrestationId,
          serviceId,
          actif: true,
        },
        select: { id: true },
      });
      if (!catalogue) {
        throw new BadRequestException("Prestation catalogue introuvable");
      }
      const existing = await this.prisma.offrePrestation.findFirst({
        where: {
          prestataireServiceId: link.id,
          cataloguePrestationId,
        },
      });
      if (existing) {
        const updated = await this.prisma.offrePrestation.update({
          where: { id: existing.id },
          data: {
            libelle: dto.libelle.trim(),
            description: dto.description?.trim() || null,
            prix: dto.prix ?? null,
            actif: true,
          },
        });
        return this.formatOffre(updated);
      }
    }
    const ordre = await this.prisma.offrePrestation.count({
      where: { prestataireServiceId: link.id },
    });
    const created = await this.prisma.offrePrestation.create({
      data: {
        prestataireServiceId: link.id,
        cataloguePrestationId: cataloguePrestationId ?? null,
        libelle: dto.libelle.trim(),
        description: dto.description?.trim() || null,
        prix: dto.prix ?? null,
        ordre,
      },
    });
    return this.formatOffre(created);
  }

  async updateOffre(
    userId: string,
    offreId: string,
    dto: UpsertOffrePrestationDto,
  ) {
    const offre = await this.requireOwnOffre(userId, offreId);
    const updated = await this.prisma.offrePrestation.update({
      where: { id: offre.id },
      data: {
        libelle: dto.libelle.trim(),
        description: dto.description?.trim() || null,
        prix: dto.prix ?? null,
        actif: true,
        ...(dto.cataloguePrestationId?.trim()
          ? { cataloguePrestationId: dto.cataloguePrestationId.trim() }
          : {}),
      },
    });
    return this.formatOffre(updated);
  }

  async deleteOffre(userId: string, offreId: string) {
    const offre = await this.requireOwnOffre(userId, offreId);
    const used = await this.prisma.demandePrestation.count({
      where: { offrePrestationId: offre.id },
    });
    if (used > 0) {
      const hidden = await this.prisma.offrePrestation.update({
        where: { id: offre.id },
        data: { actif: false },
      });
      return this.formatOffre(hidden);
    }
    await this.prisma.offrePrestation.delete({ where: { id: offre.id } });
    return { id: offre.id, deleted: true };
  }

  private async requirePrestataire(userId: string) {
    const prestataire = await this.prisma.prestataire.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!prestataire) {
      throw new BadRequestException("Profil prestataire introuvable");
    }
    return prestataire;
  }

  private async requireOwnOffre(userId: string, offreId: string) {
    const prestataire = await this.requirePrestataire(userId);
    const offre = await this.prisma.offrePrestation.findFirst({
      where: {
        id: offreId,
        prestataireService: { prestataireId: prestataire.id },
      },
    });
    if (!offre) {
      throw new NotFoundException("Prestation introuvable");
    }
    return offre;
  }

  private formatOffre(offre: {
    id: string;
    libelle: string;
    description: string | null;
    prix: unknown;
    actif: boolean;
    cataloguePrestationId?: string | null;
  }) {
    return {
      id: offre.id,
      libelle: offre.libelle,
      description: offre.description,
      prix: offre.prix != null ? Number(offre.prix) : null,
      actif: offre.actif,
      cataloguePrestationId: offre.cataloguePrestationId ?? null,
    };
  }
}
