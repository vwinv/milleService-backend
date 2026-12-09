import {
  BadRequestException,
  Injectable,
} from "@nestjs/common";
import { randomInt } from "node:crypto";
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
      const sponsor = await tx.user.findUnique({
        where: { id: sponsorId },
        select: { role: true },
      });
      // Points de parrainage : particuliers uniquement.
      if (sponsor?.role !== Role.PARTICULIER) return;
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
    // Les points ne paient plus les prestations (cadeaux clients à venir).
    if (Math.floor(requestedPoints) > 0) {
      throw new BadRequestException(
        "Les points ne peuvent plus être utilisés pour payer une prestation",
      );
    }
    return this.prisma.$transaction(async (tx) => {
      await this.releaseReservation(tx, prestationId);
      return {
        points: 0,
        discountFcfa: 0,
        amountDue: Math.max(0, grossFcfa),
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
    // Points fidélité : clients uniquement (pas les prestataires).
    await this.credit(tx, {
      userId: params.clientUserId,
      points: PRESTATION_POINTS,
      type: PointMovementType.PRESTATION,
      reference: `prestation:${params.prestationId}:client`,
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
    // Prestataires : plus de programme points. Clients : solde pour cadeaux futurs.
    const points =
      user.role === Role.PRESTATAIRE ? 0 : (user.particulier?.points ?? 0);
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
      usage: user.role === Role.PRESTATAIRE ? "none" : "cadeau",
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
    const clients = await this.prisma.particulier.findMany({
      orderBy: [{ points: "desc" }, { nom: "asc" }],
      select: {
        id: true,
        nom: true,
        prenom: true,
        telephone: true,
        points: true,
        user: { select: { codeParrainage: true } },
      },
    });
    return {
      valeurPointFcfa: POINT_VALUE_FCFA,
      prestataires: [] as Array<{
        id: string;
        nom: string;
        telephone: string | null;
        points: number;
        codeParrainage: string | null;
      }>,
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
    _prestataireId: string,
    _libelle: string,
    _points: number,
  ) {
    throw new BadRequestException(
      "Le programme points prestataire est désactivé",
    );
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
      // Programme points prestataire désactivé : aucun crédit/débit.
      return;
    }
    throw new BadRequestException("Profil introuvable pour les points");
  }
}
