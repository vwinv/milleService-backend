import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { randomBytes, randomInt } from "crypto";
import { Prisma, Role } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { MailService } from "../mail/mail.service.js";
import { PointsService } from "../points/points.service.js";
import {
  RhContratsService,
  type RhContratPatchBody,
} from "./rh-contrats.service.js";

function normalizeZones(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((z) => String(z ?? "").trim())
    .filter(Boolean)
    .slice(0, 20);
}

@Injectable()
export class SuperviseursService {
  private readonly logger = new Logger(SuperviseursService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly points: PointsService,
    private readonly rhContrats: RhContratsService,
  ) {}

  private generateTempPassword(): string {
    const alphabet =
      "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let out = "";
    for (let i = 0; i < 10; i += 1) {
      out += alphabet[randomInt(alphabet.length)];
    }
    return `${out}${randomBytes(1).toString("hex")}`;
  }

  private mapRow(
    row: {
      id: string;
      userId?: string | null;
      displayName: string;
      email: string;
      telephone: string | null;
      avatarUrl: string | null;
      zones: string[];
      actif: boolean;
      startedAt: Date;
      createdAt: Date;
      updatedAt: Date;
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
    counts: { affectees: number; enCours: number },
    extras?: { emailSent?: boolean; accountCreated?: boolean },
  ) {
    return {
      id: row.id,
      userId: row.userId ?? null,
      displayName: row.displayName,
      email: row.email,
      telephone: row.telephone,
      avatarUrl: row.avatarUrl,
      zones: row.zones ?? [],
      actif: row.actif,
      statut: row.actif ? "Actif" : "Inactif",
      startedAt: row.startedAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      affectees: counts.affectees,
      enCours: counts.enCours,
      accountCreated: extras?.accountCreated ?? Boolean(row.userId),
      emailSent: extras?.emailSent ?? false,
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

  async list(opts?: { q?: string; actif?: boolean }) {
    const q = opts?.q?.trim();
    const where: Prisma.SuperviseurWhereInput = {
      ...(opts?.actif === undefined ? {} : { actif: opts.actif }),
      ...(q
        ? {
            OR: [
              { displayName: { contains: q, mode: "insensitive" } },
              { email: { contains: q, mode: "insensitive" } },
              { telephone: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.superviseur.findMany({
      where,
      orderBy: [{ actif: "desc" }, { displayName: "asc" }],
    });

    const ids = rows.map((r) => r.id);
    const names = rows.map((r) => r.displayName);

    const [byId, byName, enCoursById, enCoursByName] = await Promise.all([
      ids.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["superviseurId"],
            where: { superviseurId: { in: ids } },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      names.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["superviseurNom"],
            where: {
              superviseurId: null,
              superviseurNom: { in: names },
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["superviseurId"],
            where: { superviseurId: { in: ids }, statut: "EN_COURS" },
            _count: { _all: true },
          })
        : Promise.resolve([]),
      names.length
        ? this.prisma.entrepriseDemande.groupBy({
            by: ["superviseurNom"],
            where: {
              superviseurId: null,
              superviseurNom: { in: names },
              statut: "EN_COURS",
            },
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);

    const affecteesId = new Map<string, number>();
    for (const g of byId) {
      if (g.superviseurId) affecteesId.set(g.superviseurId, g._count._all);
    }
    const affecteesName = new Map<string, number>();
    for (const g of byName) {
      if (g.superviseurNom) affecteesName.set(g.superviseurNom, g._count._all);
    }
    const enCoursId = new Map<string, number>();
    for (const g of enCoursById) {
      if (g.superviseurId) enCoursId.set(g.superviseurId, g._count._all);
    }
    const enCoursName = new Map<string, number>();
    for (const g of enCoursByName) {
      if (g.superviseurNom) enCoursName.set(g.superviseurNom, g._count._all);
    }

    const items = rows.map((row) =>
      this.mapRow(row, {
        affectees:
          (affecteesId.get(row.id) ?? 0) +
          (affecteesName.get(row.displayName) ?? 0),
        enCours:
          (enCoursId.get(row.id) ?? 0) +
          (enCoursName.get(row.displayName) ?? 0),
      }),
    );

    const [total, actifs, prestatairesInternesTotal] = await Promise.all([
      this.prisma.superviseur.count(),
      this.prisma.superviseur.count({ where: { actif: true } }),
      this.prisma.prestataireInterne.count(),
    ]);

    return {
      stats: {
        total,
        actifs,
        inactifs: total - actifs,
        prestataires: prestatairesInternesTotal,
      },
      items,
    };
  }

  async getById(id: string) {
    const row = await this.prisma.superviseur.findUnique({ where: { id } });
    if (!row) throw new NotFoundException("Superviseur introuvable");

    const [affectees, enCours] = await Promise.all([
      this.prisma.entrepriseDemande.count({
        where: {
          OR: [
            { superviseurId: id },
            { superviseurId: null, superviseurNom: row.displayName },
          ],
        },
      }),
      this.prisma.entrepriseDemande.count({
        where: {
          statut: "EN_COURS",
          OR: [
            { superviseurId: id },
            { superviseurId: null, superviseurNom: row.displayName },
          ],
        },
      }),
    ]);

    return this.mapRow(row, { affectees, enCours });
  }

  async create(body: {
    displayName?: string;
    email?: string;
    telephone?: string | null;
    zones?: string[];
    actif?: boolean;
    startedAt?: string | null;
  }) {
    const displayName = String(body.displayName ?? "").trim();
    const email = String(body.email ?? "")
      .trim()
      .toLowerCase();
    if (!displayName) {
      throw new BadRequestException("Le nom du superviseur est requis");
    }
    if (!email || !email.includes("@")) {
      throw new BadRequestException("Email invalide");
    }

    const existingSup = await this.prisma.superviseur.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingSup) {
      throw new ConflictException("Un superviseur existe déjà avec cet email");
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true },
    });
    if (existingUser) {
      throw new ConflictException(
        "Un compte existe déjà avec cet e-mail. Utilisez une autre adresse.",
      );
    }

    let startedAt = new Date();
    if (body.startedAt) {
      const d = new Date(body.startedAt);
      if (!Number.isNaN(d.getTime())) startedAt = d;
    }

    const temporaryPassword = this.generateTempPassword();
    const bcrypt = await import("bcrypt");
    const passwordHash = await bcrypt.hash(temporaryPassword, 10);
    const codeParrainage = await this.points.generateCode();

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        role: Role.SUPERVISEUR,
        emailVerified: true,
        displayName,
        codeParrainage,
        superviseur: {
          create: {
            displayName,
            email,
            telephone: body.telephone?.trim() || null,
            zones: normalizeZones(body.zones),
            actif: body.actif !== false,
            startedAt,
          },
        },
      },
      include: { superviseur: true },
    });

    const row = user.superviseur;
    if (!row) {
      throw new BadRequestException("Création du superviseur échouée");
    }

    let emailSent = false;
    try {
      emailSent = await this.mail.sendCompteSuperviseurOuvert({
        to: email,
        displayName,
        temporaryPassword,
      });
    } catch (e) {
      this.logger.warn(
        `E-mail accès superviseur non envoyé (${email}): ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }

    return {
      ...this.mapRow(
        row,
        { affectees: 0, enCours: 0 },
        { accountCreated: true, emailSent },
      ),
      message: emailSent
        ? "Superviseur créé. Un e-mail d’accès a été envoyé."
        : "Superviseur et compte créés. L’e-mail n’a pas pu être envoyé (SMTP).",
    };
  }

  async update(
    id: string,
    body: {
      displayName?: string;
      email?: string;
      telephone?: string | null;
      zones?: string[];
      actif?: boolean;
      startedAt?: string | null;
    } & RhContratPatchBody,
  ) {
    const current = await this.prisma.superviseur.findUnique({
      where: { id },
      select: { id: true, displayName: true, userId: true, email: true },
    });
    if (!current) throw new NotFoundException("Superviseur introuvable");

    const data: Prisma.SuperviseurUpdateInput = {
      ...(this.rhContrats.buildContratPatch(body) as Prisma.SuperviseurUpdateInput),
    };
    if (body.displayName !== undefined) {
      const displayName = String(body.displayName).trim();
      if (!displayName) {
        throw new BadRequestException("Le nom du superviseur est requis");
      }
      data.displayName = displayName;
    }
    if (body.email !== undefined) {
      const email = String(body.email).trim().toLowerCase();
      if (!email || !email.includes("@")) {
        throw new BadRequestException("Email invalide");
      }
      const clash = await this.prisma.superviseur.findFirst({
        where: { email, NOT: { id } },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException("Un superviseur existe déjà avec cet email");
      }
      if (current.userId) {
        const userClash = await this.prisma.user.findFirst({
          where: { email, NOT: { id: current.userId } },
          select: { id: true },
        });
        if (userClash) {
          throw new ConflictException(
            "Un compte existe déjà avec cet e-mail.",
          );
        }
      }
      data.email = email;
    }
    if (body.telephone !== undefined) {
      data.telephone = body.telephone?.trim() || null;
    }
    if (body.zones !== undefined) {
      data.zones = normalizeZones(body.zones);
    }
    if (body.actif !== undefined) {
      data.actif = Boolean(body.actif);
    }
    if (body.startedAt !== undefined) {
      if (body.startedAt == null || body.startedAt === "") {
        // keep current
      } else {
        const d = new Date(body.startedAt);
        if (Number.isNaN(d.getTime())) {
          throw new BadRequestException("Date de début invalide");
        }
        data.startedAt = d;
      }
    }

    const row = await this.prisma.superviseur.update({
      where: { id },
      data,
    });

    if (current.userId) {
      const userData: Prisma.UserUpdateInput = {};
      if (typeof data.displayName === "string") {
        userData.displayName = data.displayName;
      }
      if (typeof data.email === "string") {
        userData.email = data.email;
      }
      if (Object.keys(userData).length) {
        await this.prisma.user.update({
          where: { id: current.userId },
          data: userData,
        });
      }
    }

    if (
      typeof data.displayName === "string" &&
      data.displayName !== current.displayName
    ) {
      await this.prisma.entrepriseDemande.updateMany({
        where: { superviseurId: id },
        data: { superviseurNom: data.displayName },
      });
    }

    return this.getById(row.id);
  }

  async remove(id: string) {
    const current = await this.prisma.superviseur.findUnique({
      where: { id },
      select: { id: true, userId: true },
    });
    if (!current) throw new NotFoundException("Superviseur introuvable");

    await this.prisma.entrepriseDemande.updateMany({
      where: { superviseurId: id },
      data: { superviseurId: null },
    });
    await this.prisma.superviseur.delete({ where: { id } });
    if (current.userId) {
      await this.prisma.user.delete({ where: { id: current.userId } }).catch(() => {
        /* compte déjà absent */
      });
    }
    return { ok: true };
  }
}
