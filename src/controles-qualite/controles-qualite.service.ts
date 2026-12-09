import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import * as bcrypt from "bcrypt";
import {
  Prisma,
  StatutControleQualite,
  TypeSourceControle,
} from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { YasSmsService } from "../sms/yas-sms.service.js";

const OPEN_STATUTS: StatutControleQualite[] = [
  StatutControleQualite.A_VERIFIER,
  StatutControleQualite.EN_VISITE,
];

@Injectable()
export class ControlesQualiteService {
  private readonly logger = new Logger(ControlesQualiteService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly sms: YasSmsService,
  ) {}

  /** Notification in-app/push + SMS à chaque affectation. */
  private async notifyAffectation(
    superviseurId: string,
    controleId: string,
    typeSource: TypeSourceControle,
  ) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { id: superviseurId },
      select: {
        telephone: true,
        displayName: true,
        userId: true,
      },
    });
    if (!superviseur) return;

    const label =
      typeSource === TypeSourceControle.PRESTATION_B2C
        ? "prestation"
        : "demande entreprise";
    const title = "Nouveau contrôle à vérifier";
    const body = `Un contrôle qualité (${label}) vous a été affecté. Consultez votre espace superviseur.`;
    const smsText = `Mille Services: un controle qualite vous a ete affecte. Connectez-vous a votre espace superviseur.`;

    const tasks: Promise<unknown>[] = [
      this.sms.send(superviseur.telephone, smsText),
    ];
    if (superviseur.userId) {
      tasks.push(
        this.notifications.sendToUser(superviseur.userId, {
          title,
          body,
          type: "controle_qualite_affecte",
          data: { controleId, typeSource },
        }),
      );
    }

    await Promise.allSettled(tasks);
  }

  /**
   * Superviseur actif avec le moins de contrôles ouverts.
   * Égalité → celui affecté le moins récemment (jamais affecté en premier).
   */
  async pickSuperviseurEquitable(): Promise<string | null> {
    const actifs = await this.prisma.superviseur.findMany({
      where: { actif: true, disponible: true },
      select: { id: true },
    });
    if (!actifs.length) return null;

    const ids = actifs.map((s) => s.id);
    const [openGroups, lastGroups] = await Promise.all([
      this.prisma.controleQualite.groupBy({
        by: ["superviseurId"],
        where: {
          superviseurId: { in: ids },
          statut: { in: OPEN_STATUTS },
        },
        _count: { _all: true },
      }),
      this.prisma.controleQualite.groupBy({
        by: ["superviseurId"],
        where: {
          superviseurId: { in: ids },
          affecteAt: { not: null },
        },
        _max: { affecteAt: true },
      }),
    ]);

    const openById = new Map(
      openGroups
        .filter((g) => g.superviseurId)
        .map((g) => [g.superviseurId as string, g._count._all]),
    );
    const lastById = new Map(
      lastGroups
        .filter((g) => g.superviseurId)
        .map((g) => [g.superviseurId as string, g._max.affecteAt]),
    );

    const ranked = ids
      .map((id) => ({
        id,
        open: openById.get(id) ?? 0,
        last: lastById.get(id)?.getTime() ?? 0,
      }))
      .sort((a, b) => a.open - b.open || a.last - b.last);

    return ranked[0]?.id ?? null;
  }

  /** Même parsing que l’app mobile (imageUrl = URLs http séparées). */
  private parsePrestationPhotoUrls(imageUrl: string | null | undefined): string[] {
    const raw = String(imageUrl || "").trim();
    if (!raw) return [];
    return raw
      .split(/[\s,|;]+/)
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//i.test(u));
  }

  private serialize(row: {
    id: string;
    typeSource: TypeSourceControle;
    prestationId: string | null;
    entrepriseDemandeId: string | null;
    superviseurId: string | null;
    statut: StatutControleQualite;
    affecteAt: Date | null;
    demarreAt: Date | null;
    clotureAt: Date | null;
    note: string | null;
    photos: Prisma.JsonValue | null;
    rapport?: Prisma.JsonValue | null;
    createdAt: Date;
    updatedAt: Date;
    superviseur?: { id: string; displayName: string; telephone: string | null } | null;
    prestation?: {
      id: string;
      adresse: string | null;
      ville: string | null;
      statut: string;
      description: string | null;
      noteParticulier: string | null;
      imageUrl: string | null;
      createdAt: Date;
      acceptedAt: Date | null;
      startedAt: Date | null;
      completedAt: Date | null;
      prestataire?: {
        nom: string;
        telephone: string | null;
        avatarUrl: string | null;
        avis?: { note: number }[];
      } | null;
      particulier?: {
        prenom: string;
        nom: string;
        telephone: string | null;
        user?: { email: string } | null;
      } | null;
      prestataireService?: { service?: { libelle: string } | null } | null;
      lignes?: { libelle: string }[];
    } | null;
    entrepriseDemande?: {
      id: string;
      titre: string;
      description: string | null;
      statut: string;
      serviceType: string | null;
      prestations: Prisma.JsonValue;
      prestataireNom: string | null;
      createdAt: Date;
      updatedAt: Date;
      entreprise?: {
        nom: string;
        telephone: string | null;
        emailContact: string | null;
        representant: string | null;
        fonction: string | null;
      } | null;
      site?: {
        nom: string;
        adresse: string | null;
        ville: string | null;
        contact: string | null;
        telephone: string | null;
      } | null;
      prestataire?: {
        nom: string;
        telephone: string | null;
        avatarUrl: string | null;
        avis?: { note: number }[];
      } | null;
      prestataireInterne?: {
        displayName: string;
        telephone: string | null;
        avatarUrl: string | null;
        service?: { libelle: string } | null;
      } | null;
    } | null;
  }) {
    const photos = Array.isArray(row.photos)
      ? (row.photos as unknown[]).filter((u) => typeof u === "string")
      : [];

    const avgNote = (avis?: { note: number }[]) => {
      if (!avis?.length) return null;
      const sum = avis.reduce((acc, a) => acc + a.note, 0);
      return Math.round((sum / avis.length) * 10) / 10;
    };

    const b2bPrestations = Array.isArray(row.entrepriseDemande?.prestations)
      ? (row.entrepriseDemande!.prestations as unknown[])
          .map((p) => {
            if (typeof p === "string") return p;
            if (p && typeof p === "object" && "libelle" in p) {
              return String((p as { libelle?: unknown }).libelle || "");
            }
            return "";
          })
          .filter(Boolean)
      : [];

    return {
      id: row.id,
      typeSource: row.typeSource,
      prestationId: row.prestationId,
      entrepriseDemandeId: row.entrepriseDemandeId,
      superviseurId: row.superviseurId,
      statut: row.statut,
      affecteAt: row.affecteAt?.toISOString() ?? null,
      demarreAt: row.demarreAt?.toISOString() ?? null,
      clotureAt: row.clotureAt?.toISOString() ?? null,
      note: row.note,
      photos,
      rapport:
        row.rapport && typeof row.rapport === "object"
          ? (row.rapport as Record<string, unknown>)
          : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      superviseur: row.superviseur
        ? {
            id: row.superviseur.id,
            displayName: row.superviseur.displayName,
            telephone: row.superviseur.telephone,
          }
        : null,
      prestation: row.prestation
        ? {
            id: row.prestation.id,
            adresse: row.prestation.adresse,
            ville: row.prestation.ville,
            statut: row.prestation.statut,
            description: row.prestation.description,
            noteParticulier: row.prestation.noteParticulier,
            imageUrl: row.prestation.imageUrl,
            photos: this.parsePrestationPhotoUrls(row.prestation.imageUrl),
            createdAt: row.prestation.createdAt.toISOString(),
            acceptedAt: row.prestation.acceptedAt?.toISOString() ?? null,
            startedAt: row.prestation.startedAt?.toISOString() ?? null,
            completedAt: row.prestation.completedAt?.toISOString() ?? null,
            prestataireNom: row.prestation.prestataire?.nom ?? null,
            prestataireTelephone: row.prestation.prestataire?.telephone ?? null,
            prestataireAvatarUrl: row.prestation.prestataire?.avatarUrl ?? null,
            prestataireNote: avgNote(row.prestation.prestataire?.avis),
            clientNom: row.prestation.particulier
              ? `${row.prestation.particulier.prenom} ${row.prestation.particulier.nom}`.trim()
              : null,
            clientTelephone: row.prestation.particulier?.telephone ?? null,
            clientEmail: row.prestation.particulier?.user?.email ?? null,
            serviceLibelle:
              row.prestation.prestataireService?.service?.libelle ?? null,
            options: (row.prestation.lignes || []).map((l) => l.libelle),
          }
        : null,
      entrepriseDemande: row.entrepriseDemande
        ? {
            id: row.entrepriseDemande.id,
            titre: row.entrepriseDemande.titre,
            description: row.entrepriseDemande.description,
            statut: row.entrepriseDemande.statut,
            serviceType: row.entrepriseDemande.serviceType,
            options: b2bPrestations,
            createdAt: row.entrepriseDemande.createdAt.toISOString(),
            updatedAt: row.entrepriseDemande.updatedAt.toISOString(),
            entrepriseNom: row.entrepriseDemande.entreprise?.nom ?? null,
            entrepriseTelephone:
              row.entrepriseDemande.entreprise?.telephone ?? null,
            entrepriseEmail:
              row.entrepriseDemande.entreprise?.emailContact ?? null,
            contactNom: row.entrepriseDemande.entreprise?.representant ?? null,
            contactFonction: row.entrepriseDemande.entreprise?.fonction ?? null,
            siteNom: row.entrepriseDemande.site?.nom ?? null,
            siteAdresse: row.entrepriseDemande.site?.adresse ?? null,
            siteVille: row.entrepriseDemande.site?.ville ?? null,
            siteContact: row.entrepriseDemande.site?.contact ?? null,
            siteTelephone: row.entrepriseDemande.site?.telephone ?? null,
            prestataireNom:
              row.entrepriseDemande.prestataire?.nom ||
              row.entrepriseDemande.prestataireInterne?.displayName ||
              row.entrepriseDemande.prestataireNom ||
              null,
            prestataireTelephone:
              row.entrepriseDemande.prestataire?.telephone ||
              row.entrepriseDemande.prestataireInterne?.telephone ||
              null,
            prestataireAvatarUrl:
              row.entrepriseDemande.prestataire?.avatarUrl ||
              row.entrepriseDemande.prestataireInterne?.avatarUrl ||
              null,
            prestataireMetier:
              row.entrepriseDemande.prestataireInterne?.service?.libelle ||
              row.entrepriseDemande.serviceType ||
              null,
            prestataireNote: avgNote(row.entrepriseDemande.prestataire?.avis),
          }
        : null,
    };
  }

  private detailInclude() {
    return {
      superviseur: {
        select: { id: true, displayName: true, telephone: true },
      },
      prestation: {
        select: {
          id: true,
          adresse: true,
          ville: true,
          statut: true,
          description: true,
          noteParticulier: true,
          imageUrl: true,
          createdAt: true,
          acceptedAt: true,
          startedAt: true,
          completedAt: true,
          prestataire: {
            select: {
              nom: true,
              telephone: true,
              avatarUrl: true,
              avis: { select: { note: true }, take: 50 },
            },
          },
          particulier: {
            select: {
              prenom: true,
              nom: true,
              telephone: true,
              user: { select: { email: true } },
            },
          },
          prestataireService: {
            select: { service: { select: { libelle: true } } },
          },
          lignes: { select: { libelle: true }, take: 20 },
        },
      },
      entrepriseDemande: {
        select: {
          id: true,
          titre: true,
          description: true,
          statut: true,
          serviceType: true,
          prestations: true,
          prestataireNom: true,
          createdAt: true,
          updatedAt: true,
          entreprise: {
            select: {
              nom: true,
              telephone: true,
              emailContact: true,
              representant: true,
              fonction: true,
            },
          },
          site: {
            select: {
              nom: true,
              adresse: true,
              ville: true,
              contact: true,
              telephone: true,
            },
          },
          prestataire: {
            select: {
              nom: true,
              telephone: true,
              avatarUrl: true,
              avis: { select: { note: true }, take: 50 },
            },
          },
          prestataireInterne: {
            select: {
              displayName: true,
              telephone: true,
              avatarUrl: true,
              service: { select: { libelle: true } },
            },
          },
        },
      },
    } as const;
  }

  private async historiqueSiteFor(row: {
    id: string;
    superviseurId: string | null;
    prestationId: string | null;
    entrepriseDemandeId: string | null;
    prestation?: { adresse: string | null; ville: string | null } | null;
  }) {
    if (!row.superviseurId) return [] as ReturnType<ControlesQualiteService["serialize"]>[];

    const where: Prisma.ControleQualiteWhereInput = {
      superviseurId: row.superviseurId,
      id: { not: row.id },
    };

    if (row.entrepriseDemandeId) {
      const ed = await this.prisma.entrepriseDemande.findUnique({
        where: { id: row.entrepriseDemandeId },
        select: { siteId: true, entrepriseId: true },
      });
      if (ed?.siteId) {
        where.entrepriseDemande = { siteId: ed.siteId };
      } else if (ed?.entrepriseId) {
        where.entrepriseDemande = { entrepriseId: ed.entrepriseId };
      } else {
        return [];
      }
    } else if (row.prestationId && row.prestation) {
      const adresse = row.prestation.adresse?.trim() || null;
      const ville = row.prestation.ville?.trim() || null;
      if (!adresse && !ville) return [];
      where.prestation = {
        ...(adresse ? { adresse } : {}),
        ...(ville ? { ville } : {}),
      };
    } else {
      return [];
    }

    const rows = await this.prisma.controleQualite.findMany({
      where,
      include: this.detailInclude(),
      orderBy: [{ createdAt: "desc" }],
      take: 8,
    });
    return rows.map((r) => this.serialize(r));
  }

  async ensureFromPrestation(prestationId: string) {
    const existing = await this.prisma.controleQualite.findUnique({
      where: { prestationId },
      include: this.detailInclude(),
    });
    if (existing) return this.serialize(existing);

    const superviseurId = await this.pickSuperviseurEquitable();
    const now = new Date();
    try {
      const created = await this.prisma.controleQualite.create({
        data: {
          typeSource: TypeSourceControle.PRESTATION_B2C,
          prestationId,
          superviseurId,
          affecteAt: superviseurId ? now : null,
          statut: StatutControleQualite.A_VERIFIER,
        },
        include: this.detailInclude(),
      });
      if (superviseurId) {
        await this.notifyAffectation(
          superviseurId,
          created.id,
          TypeSourceControle.PRESTATION_B2C,
        );
      }
      return this.serialize(created);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const again = await this.prisma.controleQualite.findUnique({
          where: { prestationId },
          include: this.detailInclude(),
        });
        if (again) return this.serialize(again);
      }
      this.logger.error(
        `Création contrôle B2C échouée (${prestationId})`,
        err instanceof Error ? err.stack : err,
      );
      throw err;
    }
  }

  async ensureFromDemandeB2b(entrepriseDemandeId: string) {
    const existing = await this.prisma.controleQualite.findUnique({
      where: { entrepriseDemandeId },
      include: this.detailInclude(),
    });
    if (existing) return this.serialize(existing);

    const superviseurId = await this.pickSuperviseurEquitable();
    const now = new Date();
    try {
      const created = await this.prisma.controleQualite.create({
        data: {
          typeSource: TypeSourceControle.DEMANDE_B2B,
          entrepriseDemandeId,
          superviseurId,
          affecteAt: superviseurId ? now : null,
          statut: StatutControleQualite.A_VERIFIER,
        },
        include: this.detailInclude(),
      });
      if (superviseurId) {
        await this.notifyAffectation(
          superviseurId,
          created.id,
          TypeSourceControle.DEMANDE_B2B,
        );
      }
      return this.serialize(created);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const again = await this.prisma.controleQualite.findUnique({
          where: { entrepriseDemandeId },
          include: this.detailInclude(),
        });
        if (again) return this.serialize(again);
      }
      this.logger.error(
        `Création contrôle B2B échouée (${entrepriseDemandeId})`,
        err instanceof Error ? err.stack : err,
      );
      throw err;
    }
  }

  /** Appelé à la fin de prestation — ne doit pas faire échouer le flux métier. */
  async onPrestationTermineeSafe(prestationId: string) {
    try {
      return await this.ensureFromPrestation(prestationId);
    } catch (err) {
      this.logger.warn(
        `Contrôle qualité non créé pour prestation ${prestationId}`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }

  async onDemandeTermineeSafe(entrepriseDemandeId: string) {
    try {
      return await this.ensureFromDemandeB2b(entrepriseDemandeId);
    } catch (err) {
      this.logger.warn(
        `Contrôle qualité non créé pour demande ${entrepriseDemandeId}`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }

  async listAdmin(query?: {
    statut?: string;
    superviseurId?: string;
    nonAffectes?: boolean;
  }) {
    const where: Prisma.ControleQualiteWhereInput = {};
    if (query?.statut) {
      where.statut = query.statut as StatutControleQualite;
    }
    if (query?.nonAffectes) {
      where.superviseurId = null;
    } else if (query?.superviseurId) {
      where.superviseurId = query.superviseurId;
    }

    const rows = await this.prisma.controleQualite.findMany({
      where,
      include: this.detailInclude(),
      orderBy: [{ createdAt: "desc" }],
      take: 200,
    });
    return { items: rows.map((r) => this.serialize(r)) };
  }

  async getById(id: string) {
    const row = await this.prisma.controleQualite.findUnique({
      where: { id },
      include: this.detailInclude(),
    });
    if (!row) throw new NotFoundException("Contrôle introuvable");
    const base = this.serialize(row);
    const historiqueSite = await this.historiqueSiteFor(row);
    return { ...base, historiqueSite };
  }

  async getForSuperviseurUser(userId: string, id: string) {
    const row = await this.requireOwned(userId, id, false);
    const base = this.serialize(row);
    const historiqueSite = await this.historiqueSiteFor(row);
    return { ...base, historiqueSite };
  }

  async listForSuperviseurUser(userId: string, query?: { statut?: string }) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { userId },
      select: { id: true, actif: true },
    });
    if (!superviseur) {
      throw new ForbiddenException("Profil superviseur introuvable");
    }

    const where: Prisma.ControleQualiteWhereInput = {
      superviseurId: superviseur.id,
    };
    if (query?.statut && query.statut !== "ALL") {
      where.statut = query.statut as StatutControleQualite;
    } else if (!query?.statut) {
      where.statut = { in: OPEN_STATUTS };
    }

    const rows = await this.prisma.controleQualite.findMany({
      where,
      include: this.detailInclude(),
      orderBy: [{ createdAt: query?.statut === "ALL" ? "desc" : "asc" }],
      take: 100,
    });
    return {
      superviseurId: superviseur.id,
      items: rows.map((r) => this.serialize(r)),
    };
  }

  async dashboardForSuperviseurUser(userId: string) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { userId },
      select: {
        id: true,
        displayName: true,
        email: true,
        telephone: true,
        zones: true,
        actif: true,
        disponible: true,
        startedAt: true,
      },
    });
    if (!superviseur) {
      throw new ForbiddenException("Profil superviseur introuvable");
    }

    const rows = await this.prisma.controleQualite.findMany({
      where: { superviseurId: superviseur.id },
      include: this.detailInclude(),
      orderBy: [{ createdAt: "desc" }],
      take: 200,
    });
    const items = rows.map((r) => this.serialize(r));
    const aVerifier = items.filter(
      (i) => i.statut === StatutControleQualite.A_VERIFIER,
    );
    const enVisite = items.filter(
      (i) => i.statut === StatutControleQualite.EN_VISITE,
    );
    const termines = items.filter(
      (i) =>
        i.statut === StatutControleQualite.VALIDEE ||
        i.statut === StatutControleQualite.ANOMALIE,
    );
    const aRealiser = [...aVerifier, ...enVisite];

    return {
      superviseur: {
        id: superviseur.id,
        displayName: superviseur.displayName,
        email: superviseur.email,
        telephone: superviseur.telephone,
        zones: superviseur.zones,
        actif: superviseur.actif,
        disponible: superviseur.disponible,
        startedAt: superviseur.startedAt,
      },
      stats: {
        recus: items.length,
        enAttente: aVerifier.length,
        enCours: enVisite.length,
        termines: termines.length,
        aRealiser: aRealiser.length,
      },
      recent: items.slice(0, 8),
      aRealiser: aRealiser.slice(0, 5),
    };
  }

  async updateProfilSuperviseur(
    userId: string,
    body: { telephone?: string; email?: string },
  ) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { userId },
      select: { id: true, email: true, telephone: true },
    });
    if (!superviseur) {
      throw new ForbiddenException("Profil superviseur introuvable");
    }

    const telephone =
      body.telephone !== undefined
        ? String(body.telephone || "").trim() || null
        : undefined;
    const emailRaw =
      body.email !== undefined ? String(body.email || "").trim().toLowerCase() : undefined;

    if (emailRaw !== undefined) {
      if (!emailRaw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
        throw new BadRequestException("E-mail invalide");
      }
      if (emailRaw !== superviseur.email) {
        const [takenUser, takenSup] = await Promise.all([
          this.prisma.user.findFirst({
            where: { email: emailRaw, NOT: { id: userId } },
            select: { id: true },
          }),
          this.prisma.superviseur.findFirst({
            where: { email: emailRaw, NOT: { id: superviseur.id } },
            select: { id: true },
          }),
        ]);
        if (takenUser || takenSup) {
          throw new BadRequestException("Cet e-mail est déjà utilisé");
        }
      }
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (emailRaw !== undefined) {
        await tx.user.update({
          where: { id: userId },
          data: { email: emailRaw },
        });
      }
      return tx.superviseur.update({
        where: { id: superviseur.id },
        data: {
          ...(telephone !== undefined ? { telephone } : {}),
          ...(emailRaw !== undefined ? { email: emailRaw } : {}),
        },
        select: {
          id: true,
          displayName: true,
          email: true,
          telephone: true,
          zones: true,
          actif: true,
          disponible: true,
          startedAt: true,
        },
      });
    });

    return {
      superviseur: updated,
      message: "Profil mis à jour.",
    };
  }

  async changePasswordSuperviseur(
    userId: string,
    currentPassword?: string,
    newPassword?: string,
  ) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!superviseur) {
      throw new ForbiddenException("Profil superviseur introuvable");
    }

    const current = String(currentPassword || "");
    const next = String(newPassword || "");
    if (current.length < 1) {
      throw new BadRequestException("Mot de passe actuel requis");
    }
    if (next.length < 8) {
      throw new BadRequestException(
        "Le nouveau mot de passe doit contenir au moins 8 caractères",
      );
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException("Compte introuvable");
    const ok = await bcrypt.compare(current, user.passwordHash);
    if (!ok) {
      throw new BadRequestException("Mot de passe actuel incorrect");
    }
    const passwordHash = await bcrypt.hash(next, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });
    return { ok: true, message: "Mot de passe mis à jour." };
  }

  async setDisponible(userId: string, disponible: boolean) {
    const superviseur = await this.prisma.superviseur.findUnique({
      where: { userId },
      select: { id: true, actif: true },
    });
    if (!superviseur) {
      throw new ForbiddenException("Profil superviseur introuvable");
    }
    if (!superviseur.actif) {
      throw new BadRequestException(
        "Compte superviseur inactif — contactez l’administration.",
      );
    }
    const updated = await this.prisma.superviseur.update({
      where: { id: superviseur.id },
      data: { disponible: Boolean(disponible) },
      select: {
        id: true,
        displayName: true,
        disponible: true,
        actif: true,
      },
    });
    return {
      id: updated.id,
      displayName: updated.displayName,
      disponible: updated.disponible,
      actif: updated.actif,
      message: updated.disponible
        ? "Activité en direct — vous pouvez recevoir des affectations."
        : "Activité en pause — aucune nouvelle affectation.",
    };
  }

  async reaffecter(
    id: string,
    body: { superviseurId?: string | null; auto?: boolean },
  ) {
    const row = await this.prisma.controleQualite.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("Contrôle introuvable");
    if (
      row.statut === StatutControleQualite.VALIDEE ||
      row.statut === StatutControleQualite.ANOMALIE
    ) {
      throw new BadRequestException(
        "Impossible de réaffecter un contrôle déjà clôturé",
      );
    }

    let superviseurId: string | null = null;
    if (body.auto) {
      superviseurId = await this.pickSuperviseurEquitable();
    } else if (body.superviseurId !== undefined) {
      const sid = body.superviseurId?.trim() || null;
      if (sid) {
        const s = await this.prisma.superviseur.findUnique({
          where: { id: sid },
          select: { id: true, actif: true },
        });
        if (!s) throw new NotFoundException("Superviseur introuvable");
        if (!s.actif) {
          throw new BadRequestException("Ce superviseur est inactif");
        }
        superviseurId = s.id;
      } else {
        superviseurId = null;
      }
    } else {
      throw new BadRequestException(
        "Indiquez superviseurId ou auto: true",
      );
    }

    const updated = await this.prisma.controleQualite.update({
      where: { id },
      data: {
        superviseurId,
        affecteAt: superviseurId ? new Date() : null,
        statut:
          row.statut === StatutControleQualite.EN_VISITE
            ? StatutControleQualite.A_VERIFIER
            : row.statut,
        demarreAt: null,
      },
      include: this.detailInclude(),
    });

    if (superviseurId && superviseurId !== row.superviseurId) {
      await this.notifyAffectation(superviseurId, updated.id, row.typeSource);
    }

    return this.serialize(updated);
  }

  /** Affecte tous les contrôles sans superviseur (équitable). */
  async repartirNonAffectes() {
    const pending = await this.prisma.controleQualite.findMany({
      where: {
        superviseurId: null,
        statut: { in: OPEN_STATUTS },
      },
      orderBy: { createdAt: "asc" },
      select: { id: true, typeSource: true },
    });
    const results: ReturnType<ControlesQualiteService["serialize"]>[] = [];
    for (const item of pending) {
      const superviseurId = await this.pickSuperviseurEquitable();
      if (!superviseurId) break;
      const updated = await this.prisma.controleQualite.update({
        where: { id: item.id },
        data: {
          superviseurId,
          affecteAt: new Date(),
        },
        include: this.detailInclude(),
      });
      await this.notifyAffectation(
        superviseurId,
        updated.id,
        item.typeSource,
      );
      results.push(this.serialize(updated));
    }
    return { affectes: results.length, items: results };
  }

  async chargeSuperviseurs() {
    const actifs = await this.prisma.superviseur.findMany({
      where: { actif: true },
      select: { id: true, displayName: true, telephone: true },
      orderBy: { displayName: "asc" },
    });
    const ids = actifs.map((s) => s.id);
    const openGroups = ids.length
      ? await this.prisma.controleQualite.groupBy({
          by: ["superviseurId"],
          where: {
            superviseurId: { in: ids },
            statut: { in: OPEN_STATUTS },
          },
          _count: { _all: true },
        })
      : [];
    const openById = new Map(
      openGroups
        .filter((g) => g.superviseurId)
        .map((g) => [g.superviseurId as string, g._count._all]),
    );
    const nonAffectes = await this.prisma.controleQualite.count({
      where: { superviseurId: null, statut: { in: OPEN_STATUTS } },
    });
    return {
      nonAffectes,
      items: actifs.map((s) => ({
        id: s.id,
        displayName: s.displayName,
        telephone: s.telephone,
        ouverts: openById.get(s.id) ?? 0,
      })),
    };
  }

  private async requireOwned(
    userId: string,
    controleId: string,
    allowAdmin = false,
  ) {
    const row = await this.prisma.controleQualite.findUnique({
      where: { id: controleId },
      include: this.detailInclude(),
    });
    if (!row) throw new NotFoundException("Contrôle introuvable");

    if (!allowAdmin) {
      const superviseur = await this.prisma.superviseur.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (!superviseur || row.superviseurId !== superviseur.id) {
        throw new ForbiddenException("Ce contrôle ne vous est pas affecté");
      }
    }
    return row;
  }

  async demarrer(userId: string, id: string, asAdmin = false) {
    const row = await this.requireOwned(userId, id, asAdmin);
    if (
      row.statut === StatutControleQualite.VALIDEE ||
      row.statut === StatutControleQualite.ANOMALIE
    ) {
      throw new BadRequestException("Contrôle déjà clôturé");
    }
    if (row.statut === StatutControleQualite.EN_VISITE) {
      return this.serialize(row);
    }
    const updated = await this.prisma.controleQualite.update({
      where: { id },
      data: {
        statut: StatutControleQualite.EN_VISITE,
        demarreAt: new Date(),
      },
      include: this.detailInclude(),
    });
    return this.serialize(updated);
  }

  async valider(
    userId: string,
    id: string,
    body: { note?: string; rapport?: Record<string, unknown> },
    asAdmin = false,
  ) {
    const row = await this.requireOwned(userId, id, asAdmin);
    if (
      row.statut === StatutControleQualite.VALIDEE ||
      row.statut === StatutControleQualite.ANOMALIE
    ) {
      throw new BadRequestException("Contrôle déjà clôturé");
    }
    const rapport = body.rapport
      ? this.sanitizeRapport(body.rapport, "valid")
      : row.rapport && typeof row.rapport === "object"
        ? {
            ...(row.rapport as Record<string, unknown>),
            st: "valid",
            validAt: new Date().toISOString().slice(0, 10),
          }
        : undefined;
    const noteFromRapport =
      typeof rapport?.obs === "string"
        ? String(rapport.obs).trim()
        : typeof rapport?.etat === "string"
          ? String(rapport.etat).trim()
          : "";
    const updated = await this.prisma.controleQualite.update({
      where: { id },
      data: {
        statut: StatutControleQualite.VALIDEE,
        clotureAt: new Date(),
        note: body.note?.trim() || noteFromRapport || row.note,
        demarreAt: row.demarreAt ?? new Date(),
        ...(rapport
          ? { rapport: rapport as Prisma.InputJsonValue }
          : {}),
        ...(rapport && Array.isArray(rapport.photos)
          ? {
              photos: (rapport.photos as { src?: string }[])
                .map((p) => (typeof p?.src === "string" ? p.src : ""))
                .filter(
                  (u) =>
                    /^https?:\/\//i.test(u) || u.startsWith("data:image/"),
                )
                .slice(0, 12) as Prisma.InputJsonValue,
            }
          : {}),
      },
      include: this.detailInclude(),
    });
    return this.serialize(updated);
  }

  async saveRapport(
    userId: string,
    id: string,
    body: { rapport?: Record<string, unknown> },
    asAdmin = false,
  ) {
    const row = await this.requireOwned(userId, id, asAdmin);
    if (
      row.statut === StatutControleQualite.VALIDEE ||
      row.statut === StatutControleQualite.ANOMALIE
    ) {
      throw new BadRequestException("Contrôle déjà clôturé");
    }
    if (!body.rapport || typeof body.rapport !== "object") {
      throw new BadRequestException("Rapport invalide");
    }
    const rapport = this.sanitizeRapport(body.rapport, "draft");
    const updated = await this.prisma.controleQualite.update({
      where: { id },
      data: {
        rapport: rapport as Prisma.InputJsonValue,
        statut: StatutControleQualite.EN_VISITE,
        demarreAt: row.demarreAt ?? new Date(),
        note:
          (typeof rapport.obs === "string" && rapport.obs.trim()) ||
          (typeof rapport.etat === "string" && rapport.etat.trim()) ||
          row.note,
      },
      include: this.detailInclude(),
    });
    return this.serialize(updated);
  }

  private sanitizeRapport(
    raw: Record<string, unknown>,
    st: "draft" | "valid",
  ): Record<string, unknown> {
    const genIn =
      raw.gen && typeof raw.gen === "object"
        ? (raw.gen as Record<string, unknown>)
        : {};
    const siteIn =
      raw.site && typeof raw.site === "object"
        ? (raw.site as Record<string, unknown>)
        : {};
    const validIn =
      raw.valid && typeof raw.valid === "object"
        ? (raw.valid as Record<string, unknown>)
        : {};
    const itemsIn =
      raw.items && typeof raw.items === "object"
        ? (raw.items as Record<string, unknown>)
        : {};
    const items: Record<string, string> = {};
    for (const [k, v] of Object.entries(itemsIn).slice(0, 20)) {
      const key = String(k).slice(0, 80);
      const val = String(v || "").slice(0, 20);
      if (["bon", "moyen", "mauvais", "na", ""].includes(val)) items[key] = val;
    }
    const photosRaw = Array.isArray(raw.photos) ? raw.photos : [];
    const photos = photosRaw
      .slice(0, 8)
      .map((p) => {
        if (!p || typeof p !== "object") return null;
        const src = String((p as { src?: unknown }).src || "").trim();
        const cap = String((p as { cap?: unknown }).cap || "").slice(0, 120);
        if (
          !src ||
          (!/^https?:\/\//i.test(src) && !src.startsWith("data:image/"))
        ) {
          return null;
        }
        // Cap data URLs (~1.5 MB) to protect DB
        if (src.startsWith("data:image/") && src.length > 1_600_000) return null;
        return { src, cap };
      })
      .filter(Boolean);

    const today = new Date().toISOString().slice(0, 10);
    return {
      st,
      savedAt: today,
      ...(st === "valid" ? { validAt: today } : {}),
      gen: {
        date: String(genIn.date || "").slice(0, 32),
        heure: String(genIn.heure || "").slice(0, 16),
        duree: String(genIn.duree || "").slice(0, 40),
        presents: String(genIn.presents || "").slice(0, 120),
      },
      site: {
        adr: String(siteIn.adr || "").slice(0, 240),
        type: String(siteIn.type || "").slice(0, 80),
        acces: String(siteIn.acces || "").slice(0, 200),
        contact: String(siteIn.contact || "").slice(0, 120),
        tel: String(siteIn.tel || "").slice(0, 40),
      },
      items,
      etat: String(raw.etat || "").slice(0, 4000),
      obs: String(raw.obs || "").slice(0, 4000),
      compl: String(raw.compl || "").slice(0, 4000),
      photos,
      valid: {
        nom: String(validIn.nom || "").slice(0, 120),
        date: String(validIn.date || today).slice(0, 32),
        ok: Boolean(validIn.ok),
      },
    };
  }

  async signalerAnomalie(
    userId: string,
    id: string,
    body: { note?: string; photos?: string[] },
    asAdmin = false,
  ) {
    const row = await this.requireOwned(userId, id, asAdmin);
    if (
      row.statut === StatutControleQualite.VALIDEE ||
      row.statut === StatutControleQualite.ANOMALIE
    ) {
      throw new BadRequestException("Contrôle déjà clôturé");
    }
    const note = body.note?.trim();
    if (!note) {
      throw new BadRequestException("Précisez la nature de l’anomalie");
    }
    const photos = (body.photos || [])
      .map((u) => String(u || "").trim())
      .filter((u) => /^https?:\/\//i.test(u))
      .slice(0, 12);

    const updated = await this.prisma.controleQualite.update({
      where: { id },
      data: {
        statut: StatutControleQualite.ANOMALIE,
        clotureAt: new Date(),
        note,
        photos,
        demarreAt: row.demarreAt ?? new Date(),
      },
      include: this.detailInclude(),
    });
    return this.serialize(updated);
  }
}
