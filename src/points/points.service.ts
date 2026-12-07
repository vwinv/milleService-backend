import {
  BadRequestException,
  Injectable,
} from "@nestjs/common";
import { randomInt, randomUUID } from "node:crypto";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  PointMovementType,
  Prisma,
  Role,
  StatutPrestation,
} from "../../generated/prisma/client.js";
import {
  POINT_VALUE_FCFA,
  PRESTATION_POINTS,
  REFERRAL_POINTS,
  reservationReference,
} from "./points.constants.js";

type Tx = Prisma.TransactionClient;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

@Injectable()
export class PointsService {
  constructor(private readonly prisma: PrismaService) {}

  async generateCode(): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let code = "";
      for (let index = 0; index < 8; index += 1) {
        code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      }
      const existing = await this.prisma.user.findUnique({
        where: { codeParrainage: code },
        select: { id: true },
      });
      if (!existing) return code;
    }
    throw new BadRequestException(
      "Impossible de générer un code de parrainage",
    );
  }

  async findSponsor(rawCode?: string | null) {
    const code = rawCode?.trim().toUpperCase() ?? "";
    if (!code) return null;
    const sponsor = await this.prisma.user.findUnique({
      where: { codeParrainage: code },
      select: { id: true, role: true },
    });
    if (
      !sponsor ||
      sponsor.role === Role.ADMIN ||
      sponsor.role === Role.ENTREPRISE
    ) {
      throw new BadRequestException("Code de parrainage invalide");
    }
    return sponsor;
  }

  async awardReferral(sponsorId: string, newUserId: string) {
    if (sponsorId === newUserId) {
      throw new BadRequestException("Code de parrainage invalide");
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: newUserId },
        data: { parraineParId: sponsorId },
      });
      await this.credit(tx, {
        userId: sponsorId,
        points: REFERRAL_POINTS,
        type: PointMovementType.PARRAINAGE,
        reference: `parrainage:${newUserId}:parrain`,
        libelle: "Parrainage d'un nouvel utilisateur",
      });
    });
  }

  async reserveForPayment(
    userId: string,
    prestationId: string,
    requestedPoints: number,
    grossFcfa: number,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.releaseReservation(tx, prestationId);
      const balance = await this.balanceOf(tx, userId);
      const payablePoints = Math.floor(grossFcfa / POINT_VALUE_FCFA);
      const points = Math.max(
        0,
        Math.min(
          Math.floor(requestedPoints),
          balance,
          payablePoints,
        ),
      );
      if (points > 0) {
        await this.debit(tx, {
          userId,
          points,
          type: PointMovementType.PAIEMENT,
          reference: reservationReference(prestationId),
          libelle: "Points utilisés pour une prestation",
          prestationId,
        });
      }
      const discountFcfa = points * POINT_VALUE_FCFA;
      return {
        points,
        discountFcfa,
        amountDue: Math.max(0, grossFcfa - discountFcfa),
      };
    });
  }

  async releaseForPayment(userId: string, prestationId: string) {
    const prestation = await this.prisma.prestation.findFirst({
      where: { id: prestationId, particulier: { userId } },
      select: { id: true, statut: true },
    });
    if (!prestation || prestation.statut !== StatutPrestation.TERMINEE) return;
    await this.prisma.$transaction((tx) =>
      this.releaseReservation(tx, prestationId),
    );
  }

  async awardPrestation(
    tx: Tx,
    params: {
      prestationId: string;
      clientUserId: string;
      providerUserId: string;
    },
  ) {
    await this.credit(tx, {
      userId: params.clientUserId,
      points: PRESTATION_POINTS,
      type: PointMovementType.PRESTATION,
      reference: `prestation:${params.prestationId}:client`,
      libelle: "Prestation terminée et payée",
      prestationId: params.prestationId,
    });
    await this.credit(tx, {
      userId: params.providerUserId,
      points: PRESTATION_POINTS,
      type: PointMovementType.PRESTATION,
      reference: `prestation:${params.prestationId}:prestataire`,
      libelle: "Prestation terminée et payée",
      prestationId: params.prestationId,
    });
  }

  async myAccount(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        codeParrainage: true,
        particulier: { select: { points: true } },
        prestataire: { select: { points: true } },
      },
    });
    if (!user) throw new BadRequestException("Compte introuvable");
    const points = user.particulier?.points ?? user.prestataire?.points ?? 0;
    let code = user.codeParrainage?.trim() ?? "";
    if (!code) {
      code = await this.generateCode();
      await this.prisma.user.update({
        where: { id: userId },
        data: { codeParrainage: code },
      });
    }
    return {
      points,
      codeParrainage: code,
      valeurPointFcfa: POINT_VALUE_FCFA,
      usage: user.role === Role.PRESTATAIRE ? "cadeau" : "paiement",
    };
  }

  async listFilleuls(userId: string) {
    const rows = await this.prisma.user.findMany({
      where: { parraineParId: userId },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        createdAt: true,
        particulier: { select: { prenom: true, nom: true } },
        prestataire: { select: { nom: true } },
      },
    });
    return {
      total: rows.length,
      filleuls: rows.map((row) => {
        const prenom = row.particulier?.prenom?.trim() ?? "";
        const nom = (row.particulier?.nom ?? row.prestataire?.nom ?? "").trim();
        return {
          id: row.id,
          nom: `${prenom} ${nom}`.trim(),
          inscritLe: row.createdAt.toISOString(),
        };
      }),
    };
  }

  async listBalances() {
    const [prestataires, clients] = await Promise.all([
      this.prisma.prestataire.findMany({
        orderBy: [{ points: "desc" }, { nom: "asc" }],
        select: {
          id: true,
          nom: true,
          telephone: true,
          points: true,
          user: { select: { codeParrainage: true } },
        },
      }),
      this.prisma.particulier.findMany({
        orderBy: [{ points: "desc" }, { nom: "asc" }],
        select: {
          id: true,
          nom: true,
          prenom: true,
          telephone: true,
          points: true,
          user: { select: { codeParrainage: true } },
        },
      }),
    ]);
    return {
      valeurPointFcfa: POINT_VALUE_FCFA,
      prestataires: prestataires.map((row) => ({
        id: row.id,
        nom: row.nom,
        telephone: row.telephone,
        points: row.points,
        codeParrainage: row.user.codeParrainage,
      })),
      clients: clients.map((row) => ({
        id: row.id,
        nom: `${row.prenom} ${row.nom}`.trim(),
        telephone: row.telephone,
        points: row.points,
        codeParrainage: row.user.codeParrainage,
      })),
    };
  }

  async distributeGift(
    prestataireId: string,
    libelle: string,
    points: number,
  ) {
    const label = libelle.trim();
    if (!label) throw new BadRequestException("Décrivez le cadeau");
    if (!Number.isInteger(points) || points <= 0) {
      throw new BadRequestException("Nombre de points invalide");
    }
    return this.prisma.$transaction(async (tx) => {
      const prestataire = await tx.prestataire.findUnique({
        where: { id: prestataireId },
        select: { id: true, nom: true, points: true, userId: true },
      });
      if (!prestataire) {
        throw new BadRequestException("Prestataire introuvable");
      }
      if (prestataire.points < points) {
        throw new BadRequestException("Points insuffisants");
      }
      await this.debit(tx, {
        userId: prestataire.userId,
        points,
        type: PointMovementType.CADEAU,
        reference: `cadeau:${randomUUID()}`,
        libelle: label,
      });
      return {
        prestataireId: prestataire.id,
        nom: prestataire.nom,
        points: prestataire.points - points,
        cadeau: label,
        pointsUtilises: points,
      };
    });
  }

  private async releaseReservation(tx: Tx, prestationId: string) {
    const existing = await tx.pointMovement.findUnique({
      where: { reference: reservationReference(prestationId) },
    });
    if (!existing || existing.points >= 0) return;
    const prestation = await tx.prestation.findUnique({
      where: { id: prestationId },
      select: { statut: true },
    });
    if (prestation?.statut === StatutPrestation.PAYEE) return;
    await this.adjustBalance(tx, existing.userId, -existing.points);
    await tx.pointMovement.delete({ where: { id: existing.id } });
  }

  private async balanceOf(tx: Tx, userId: string) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        particulier: { select: { points: true } },
        prestataire: { select: { points: true } },
      },
    });
    return user?.particulier?.points ?? user?.prestataire?.points ?? 0;
  }

  private async credit(
    tx: Tx,
    params: {
      userId: string;
      points: number;
      type: PointMovementType;
      reference: string;
      libelle: string;
      prestationId?: string;
    },
  ) {
    await tx.pointMovement.create({
      data: {
        userId: params.userId,
        points: params.points,
        type: params.type,
        reference: params.reference,
        libelle: params.libelle,
        prestationId: params.prestationId,
      },
    });
    await this.adjustBalance(tx, params.userId, params.points);
  }

  private async debit(
    tx: Tx,
    params: {
      userId: string;
      points: number;
      type: PointMovementType;
      reference: string;
      libelle: string;
      prestationId?: string;
    },
  ) {
    const balance = await this.balanceOf(tx, params.userId);
    if (balance < params.points) {
      throw new BadRequestException("Points insuffisants");
    }
    await this.credit(tx, { ...params, points: -params.points });
  }

  private async adjustBalance(tx: Tx, userId: string, delta: number) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: {
        particulier: { select: { id: true } },
        prestataire: { select: { id: true } },
      },
    });
    if (user?.particulier) {
      await tx.particulier.update({
        where: { id: user.particulier.id },
        data: { points: { increment: delta } },
      });
      return;
    }
    if (user?.prestataire) {
      await tx.prestataire.update({
        where: { id: user.prestataire.id },
        data: { points: { increment: delta } },
      });
      return;
    }
    throw new BadRequestException("Profil introuvable pour les points");
  }
}
