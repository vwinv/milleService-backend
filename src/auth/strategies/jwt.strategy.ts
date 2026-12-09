import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { PrismaService } from "../../prisma/prisma.service.js";
import { ParticulierStatut, Role } from "../../../generated/prisma/client.js";
import { requireJwtSecret } from "../../config/require-jwt-secret.js";

export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  type?: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: requireJwtSecret(),
    });
  }

  async validate(payload: JwtPayload) {
    if (!payload?.sub) {
      throw new UnauthorizedException("Token invalide");
    }
    // Un refresh token ne doit jamais servir d’access token.
    if (payload.type === "refresh") {
      throw new UnauthorizedException("Token invalide");
    }
    if (payload.role === Role.PARTICULIER) {
      const p = await this.prisma.particulier.findUnique({
        where: { userId: payload.sub },
        select: { statut: true },
      });
      if (p?.statut === ParticulierStatut.INACTIF) {
        throw new UnauthorizedException(
          "Ce compte client a été désactivé. Contactez le support si besoin.",
        );
      }
    }
    let isAdministrateur = false;
    let displayName: string | null = null;
    if (payload.role === Role.ADMIN) {
      const admin = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: { isAdministrateur: true, displayName: true, email: true },
      });
      if (!admin) {
        throw new UnauthorizedException("Compte administrateur introuvable");
      }
      isAdministrateur = Boolean(admin.isAdministrateur);
      displayName = admin.displayName?.trim() || null;
    }
    return {
      userId: payload.sub,
      email: payload.email,
      role: payload.role,
      isAdministrateur,
      displayName,
    };
  }
}
