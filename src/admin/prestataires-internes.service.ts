import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  RhContratsService,
  type RhContratPatchBody,
} from "./rh-contrats.service.js";

@Injectable()
export class PrestatairesInternesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rhContrats: RhContratsService,
  ) {}

  private mapRow(
    row: {
      id: string;
      displayName: string;
      telephone: string | null;
      serviceId: string | null;
      quartier: string | null;
      avatarUrl: string | null;
      actif: boolean;
      startedAt: Date;
      createdAt: Date;
      updatedAt: Date;
      service?: { id: string; libelle: string } | null;
      salaireMensuel?: Prisma.Decimal | null;
      dateNaissance?: Date | null;
      lieuNaissance?: string | null;
      adresse?: string | null;
      pieceIdentite?: string | null;
      typeContrat?: string | null;
      dateFinCdd?: Date | null;
      periodeEssai?: string | null;
      horaires?: string | null;
      indemnites?: string | null;
      avantages?: string | null;
      modePaiement?: string | null;
      contratUrl?: string | null;
      contratSigneUrl?: string | null;
      contratSignatureToken?: string | null;
      contratEnvoyeAt?: Date | null;
      contratSigneAt?: Date | null;
      signatureUrl?: string | null;
    },
    counts?: { affectees: number; enCours: number },
  ) {
    return {
      id: row.id,
      displayName: row.displayName,
      nom: row.displayName,
      telephone: row.telephone,
      serviceId: row.serviceId,
      metier: row.service?.libelle ?? null,
      quartier: row.quartier,
      avatarUrl: row.avatarUrl,
      actif: row.actif,
      statut: row.actif ? "Actif" : "Inactif",
      startedAt: row.startedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      affectees: counts?.affectees ?? 0,
      enCours: counts?.enCours ?? 0,
      /// Explicit: salariés MS, pas de wallet / pas de compte app.
      type: "INTERNE" as const,
      hasWallet: false,
      ...this.rhContrats.serializeContratFields({
        salaireMensuel: row.salaireMensuel ?? null,
        dateNaissance: row.dateNaissance ?? null,
        lieuNaissance: row.lieuNaissance ?? null,
        adresse: row.adresse ?? null,
        pieceIdentite: row.pieceIdentite ?? null,
        typeContrat: row.typeContrat ?? null,
        dateFinCdd: row.dateFinCdd ?? null,
        periodeEssai: row.periodeEssai ?? null,
        horaires: row.horaires ?? null,
        indemnites: row.indemnites ?? null,
        avantages: row.avantages ?? null,
        modePaiement: row.modePaiement ?? null,
        contratUrl: row.contratUrl ?? null,
        contratSigneUrl: row.contratSigneUrl ?? null,
        contratSignatureToken: row.contratSignatureToken ?? null,
        contratEnvoyeAt: row.contratEnvoyeAt ?? null,
        contratSigneAt: row.contratSigneAt ?? null,
        signatureUrl: row.signatureUrl ?? null,
        displayName: row.displayName,
        startedAt: row.startedAt,
        telephone: row.telephone,
      }),
    };
  }

  async list(opts?: { q?: string; actif?: boolean; serviceId?: string }) {
    const q = opts?.q?.trim();
    const where: Prisma.PrestataireInterneWhereInput = {
      ...(opts?.actif === undefined ? {} : { actif: opts.actif }),
      ...(opts?.serviceId ? { serviceId: opts.serviceId } : {}),
      ...(q
        ? {
            OR: [
              { displayName: { contains: q, mode: "insensitive" } },
              { telephone: { contains: q, mode: "insensitive" } },
              { quartier: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.prestataireInterne.findMany({
      where,
      include: { service: { select: { id: true, libelle: true } } },
      orderBy: [{ actif: "desc" }, { displayName: "asc" }],
    });

    const ids = rows.map((r) => r.id);
    const [byId, enCoursById] = await Promise.all([
      ids.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["prestataireInterneId"],
            where: { prestataireInterneId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["prestataireInterneId"],
            where: {
              prestataireInterneId: { in: ids },
              statut: "EN_COURS",
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);

    const affectees = new Map<string, number>();
    for (const g of byId) {
      if (g.prestataireInterneId)
        affectees.set(g.prestataireInterneId, g._count._all);
    }
    const enCours = new Map<string, number>();
    for (const g of enCoursById) {
      if (g.prestataireInterneId)
        enCours.set(g.prestataireInterneId, g._count._all);
    }

    const [total, actifs] = await Promise.all([
      this.prisma.prestataireInterne.count(),
      this.prisma.prestataireInterne.count({ where: { actif: true } }),
    ]);

    return {
      stats: { total, actifs, inactifs: total - actifs },
      items: rows.map((row) =>
        this.mapRow(row, {
          affectees: affectees.get(row.id) ?? 0,
          enCours: enCours.get(row.id) ?? 0,
        }),
      ),
    };
  }

  async getById(id: string) {
    const row = await this.prisma.prestataireInterne.findUnique({
      where: { id },
      include: { service: { select: { id: true, libelle: true } } },
    });
    if (!row) throw new NotFoundException("Prestataire interne introuvable");

    const [affectees, enCours] = await Promise.all([
      this.prisma.entrepriseDemande.count({
        where: { prestataireInterneId: id },
      }),
      this.prisma.entrepriseDemande.count({
        where: { prestataireInterneId: id, statut: "EN_COURS" },
      }),
    ]);

    return this.mapRow(row, { affectees, enCours });
  }

  async create(body: {
    displayName?: string;
    telephone?: string | null;
    serviceId?: string | null;
    quartier?: string | null;
    actif?: boolean;
  }) {
    const displayName = String(body.displayName ?? "").trim();
    if (!displayName) {
      throw new BadRequestException("Le nom du prestataire est requis");
    }

    let serviceId: string | null = body.serviceId?.trim() || null;
    if (serviceId) {
      const service = await this.prisma.service.findUnique({
        where: { id: serviceId },
        select: { id: true },
      });
      if (!service) throw new BadRequestException("Métier invalide");
    }

    const row = await this.prisma.prestataireInterne.create({
      data: {
        displayName,
        telephone: body.telephone?.trim() || null,
        serviceId,
        quartier: body.quartier?.trim() || null,
        actif: body.actif !== false,
      },
      include: { service: { select: { id: true, libelle: true } } },
    });

    return this.mapRow(row, { affectees: 0, enCours: 0 });
  }

  async update(
    id: string,
    body: {
      displayName?: string;
      telephone?: string | null;
      serviceId?: string | null;
      quartier?: string | null;
      actif?: boolean;
    } & RhContratPatchBody,
  ) {
    const current = await this.prisma.prestataireInterne.findUnique({
      where: { id },
      select: { id: true, displayName: true },
    });
    if (!current) throw new NotFoundException("Prestataire interne introuvable");

    const data: Prisma.PrestataireInterneUpdateInput = {
      ...(this.rhContrats.buildContratPatch(
        body,
      ) as Prisma.PrestataireInterneUpdateInput),
    };
    if (body.displayName !== undefined) {
      const displayName = String(body.displayName).trim();
      if (!displayName) {
        throw new BadRequestException("Le nom du prestataire est requis");
      }
      data.displayName = displayName;
    }
    if (body.telephone !== undefined) {
      data.telephone = body.telephone?.trim() || null;
    }
    if (body.quartier !== undefined) {
      data.quartier = body.quartier?.trim() || null;
    }
    if (body.actif !== undefined) {
      data.actif = Boolean(body.actif);
    }
    if (body.serviceId !== undefined) {
      const serviceId = body.serviceId?.trim() || null;
      if (serviceId) {
        const service = await this.prisma.service.findUnique({
          where: { id: serviceId },
          select: { id: true },
        });
        if (!service) throw new BadRequestException("Métier invalide");
        data.service = { connect: { id: serviceId } };
      } else {
        data.service = { disconnect: true };
      }
    }

    const row = await this.prisma.prestataireInterne.update({
      where: { id },
      data,
      include: { service: { select: { id: true, libelle: true } } },
    });

    if (
      typeof data.displayName === "string" &&
      data.displayName !== current.displayName
    ) {
      await this.prisma.entrepriseDemande.updateMany({
        where: { prestataireInterneId: id },
        data: { prestataireNom: data.displayName },
      });
    }

    return this.getById(row.id);
  }

  async remove(id: string) {
    const current = await this.prisma.prestataireInterne.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!current) throw new NotFoundException("Prestataire interne introuvable");

    await this.prisma.entrepriseDemande.updateMany({
      where: { prestataireInterneId: id },
      data: { prestataireInterneId: null },
    });
    await this.prisma.prestataireInterne.delete({ where: { id } });
    return { ok: true };
  }
}
