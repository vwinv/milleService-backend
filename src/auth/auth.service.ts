import {
  Injectable,
  ConflictException,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  Logger,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import { PrismaService } from "../prisma/prisma.service.js";
import {
  ParticulierStatut,
  Prisma,
  Role,
  StatutDocument,
  StatutVerificationPrestataire,
} from "../../generated/prisma/client.js";
import type { RegisterDto } from "./dto/register.dto.js";
import type { LoginDto } from "./dto/login.dto.js";
import type { ForgotPasswordRequestDto } from "./dto/forgot-password-request.dto.js";
import type { ForgotPasswordConfirmDto } from "./dto/forgot-password-confirm.dto.js";
import type { UpdateParticulierDto } from "./dto/update-particulier.dto.js";
import type { CreateAdresseDto } from "./dto/create-adresse.dto.js";
import { GeocodingService } from "../geocoding/geocoding.service.js";
import { AbonnementsService } from "../abonnements/abonnements.service.js";
import { WalletsService } from "../wallets/wallets.service.js";
import { PointsService } from "../points/points.service.js";
import { RetentionNotificationsService } from "../notifications/retention-notifications.service.js";
import { YasSmsService } from "../sms/yas-sms.service.js";
import { randomInt } from "crypto";
import {
  buildPrestataireNomComplet,
  collapseDuplicateNameTokens,
} from "../common/display-name.util.js";

const PASSWORD_RESET_GENERIC_MSG =
  "Si un compte correspond, un code de vérification a été envoyé.";

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly geocodingService: GeocodingService,
    private readonly abonnementsService: AbonnementsService,
    private readonly walletsService: WalletsService,
    private readonly points: PointsService,
    private readonly retention: RetentionNotificationsService,
    private readonly sms: YasSmsService,
  ) {}

  /**
   * `actif = false` tant que le profil n’est pas validé : le prestataire peut se connecter
   * pour envoyer ses documents. Blocage login seulement si admin a désactivé un compte déjà vérifié.
   */
  private assertPrestataireMayAuthenticate(user: {
    role: Role;
    prestataire: {
      actif: boolean;
      statutVerification: StatutVerificationPrestataire;
    } | null;
  }) {
    if (user.role !== Role.PRESTATAIRE || !user.prestataire) return;
    const p = user.prestataire;
    if (
      !p.actif &&
      p.statutVerification === StatutVerificationPrestataire.VERIFIE
    ) {
      throw new UnauthorizedException(
        "Votre compte a été désactivé. Veuillez contacter notre équipe pour la réactivation.",
      );
    }
  }

  /**
   * Un compte = un seul profil métier (particulier XOR prestataire XOR entreprise).
   * ADMIN n’a pas de profil métier obligatoire.
   */
  private countMetierProfiles(user: {
    particulier?: unknown;
    prestataire?: unknown;
    entreprise?: unknown;
    superviseur?: unknown;
  }): number {
    return (
      (user.particulier ? 1 : 0) +
      (user.prestataire ? 1 : 0) +
      (user.entreprise ? 1 : 0) +
      (user.superviseur ? 1 : 0)
    );
  }

  private assertExclusiveMetierProfile(user: {
    id: string;
    role: Role;
    particulier?: unknown;
    prestataire?: unknown;
    entreprise?: unknown;
    superviseur?: unknown;
  }) {
    if (user.role === Role.ADMIN) return;
    const n = this.countMetierProfiles(user);
    if (n > 1) {
      throw new ConflictException(
        "Ce compte cumule plusieurs profils (client / prestataire / entreprise). Contactez le support pour le séparer.",
      );
    }
    if (user.role === Role.PARTICULIER && !user.particulier) {
      throw new UnauthorizedException("Profil client introuvable pour ce compte.");
    }
    if (user.role === Role.PRESTATAIRE && !user.prestataire) {
      throw new UnauthorizedException(
        "Profil prestataire introuvable pour ce compte.",
      );
    }
    if (user.role === Role.ENTREPRISE && !user.entreprise) {
      throw new UnauthorizedException(
        "Espace entreprise introuvable pour ce compte.",
      );
    }
    if (user.role === Role.SUPERVISEUR && !user.superviseur) {
      throw new UnauthorizedException(
        "Profil superviseur introuvable pour ce compte.",
      );
    }
  }

  private roleMatchesExclusiveProfile(
    role: Role,
    user: {
      particulier?: unknown;
      prestataire?: unknown;
      entreprise?: unknown;
      superviseur?: unknown;
    },
  ): boolean {
    if (role === Role.ADMIN) return true;
    if (role === Role.PARTICULIER) {
      return (
        Boolean(user.particulier) &&
        !user.prestataire &&
        !user.entreprise &&
        !user.superviseur
      );
    }
    if (role === Role.PRESTATAIRE) {
      return (
        Boolean(user.prestataire) &&
        !user.particulier &&
        !user.entreprise &&
        !user.superviseur
      );
    }
    if (role === Role.ENTREPRISE) {
      return (
        Boolean(user.entreprise) &&
        !user.particulier &&
        !user.prestataire &&
        !user.superviseur
      );
    }
    if (role === Role.SUPERVISEUR) {
      return (
        Boolean(user.superviseur) &&
        !user.particulier &&
        !user.prestataire &&
        !user.entreprise
      );
    }
    return false;
  }

  async register(dto: RegisterDto) {
    try {
      const rawEmail = dto.email?.trim();
      const providedEmail =
        rawEmail && rawEmail.length > 0 ? rawEmail.toLowerCase() : null;
      if (providedEmail) {
        const existing = await this.prisma.user.findUnique({
          where: { email: providedEmail },
        });
        if (existing) {
          throw new ConflictException("Un compte existe déjà avec cet email");
        }
      }
      const sponsor = await this.points.findSponsor(dto.codeParrain);

      const passwordHash = await bcrypt.hash(dto.password, 10);
      const role = dto.role as Role;

      if (role === Role.PARTICULIER) {
        if (!dto.nom || !dto.prenom) {
          throw new ConflictException(
            "Nom et prénom requis pour un particulier",
          );
        }
        const emailForParticulier =
          providedEmail ??
          (await this.buildGeneratedEmailFromPhone(
            dto.telephone ?? "",
            "particulier",
          ));
        const adresseParticulier = dto.adresse?.trim();
        if (!adresseParticulier || adresseParticulier.length < 3) {
          throw new ConflictException("Adresse requise pour un particulier");
        }
        await this.assertNoDuplicateTelephoneForSameProfileType(
          dto.telephone,
          Role.PARTICULIER,
        );
        let lat = dto.latitude != null ? dto.latitude : null;
        let lng = dto.longitude != null ? dto.longitude : null;
        if (
          (lat == null || lng == null) &&
          adresseParticulier &&
          adresseParticulier.length >= 3
        ) {
          try {
            const coords =
              await this.geocodingService.geocodeWithFallbacks(
                adresseParticulier,
              );
            if (coords) {
              lat = coords.lat;
              lng = coords.lng;
            }
          } catch (_) {
            /* ignoré si géocodage échoue */
          }
        }
        const user = await this.prisma.user.create({
          data: {
            email: emailForParticulier,
            passwordHash,
            role: Role.PARTICULIER,
            emailVerified: true,
            codeParrainage: await this.points.generateCode(),
          },
        });
        await this.prisma.particulier.create({
          data: {
            userId: user.id,
            nom: dto.nom,
            prenom: dto.prenom,
            telephone: dto.telephone ?? null,
            adresse: dto.adresse ?? null,
            latitude: lat,
            longitude: lng,
          },
        });
        await this.attachReferral(user.id, sponsor?.id ?? null);
        try {
          await this.retention.onUserRegistered(user.id);
        } catch (e) {
          this.logger.warn(
            `rétention welcome échouée userId=${user.id}: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
        }
        const withProfile = await this.prisma.user.findUnique({
          where: { id: user.id },
          include: { particulier: true },
        });
        const access_token = this.jwtService.sign(
          { sub: user.id, email: user.email, role: user.role },
          { expiresIn: "24h" },
        );
        const refresh_token = this.jwtService.sign(
          { sub: user.id, type: "refresh" },
          { expiresIn: "7d" },
        );
        return {
          access_token,
          refresh_token,
          user: this.sanitizeUser(withProfile!),
        };
      }

      if (role === Role.PRESTATAIRE) {
        const nomComplet = buildPrestataireNomComplet({
          prenom: dto.prenom,
          nom: dto.nom,
          name: dto.name,
        });
        if (!nomComplet) {
          throw new ConflictException("Nom requis pour un prestataire");
        }
        if (!dto.telephone || dto.telephone.trim().length === 0) {
          throw new ConflictException("Telephone requis pour un prestataire");
        }
        const adressePrestataire = dto.adresse?.trim();
        if (!adressePrestataire || adressePrestataire.length < 3) {
          throw new ConflictException("Adresse requise pour un prestataire");
        }
        await this.assertNoDuplicateTelephoneForSameProfileType(
          dto.telephone,
          Role.PRESTATAIRE,
        );
        const emailForPrestataire =
          providedEmail ??
          (await this.buildGeneratedEmailFromPhone(dto.telephone));
        let lat = dto.latitude != null ? dto.latitude : null;
        let lng = dto.longitude != null ? dto.longitude : null;
        if (
          (lat == null || lng == null) &&
          adressePrestataire &&
          adressePrestataire.length >= 3
        ) {
          try {
            const coords =
              await this.geocodingService.geocodeWithFallbacks(
                adressePrestataire,
              );
            if (coords) {
              lat = coords.lat;
              lng = coords.lng;
            }
          } catch (_) {
            /* ignoré si géocodage échoue */
          }
        }
        const user = await this.prisma.user.create({
          data: {
            email: emailForPrestataire,
            passwordHash,
            role: Role.PRESTATAIRE,
            codeParrainage: await this.points.generateCode(),
          },
        });
        const prestataire = await this.prisma.prestataire.create({
          data: {
            userId: user.id,
            nom: nomComplet,
            telephone: dto.telephone ?? null,
            adresse: dto.adresse?.trim() ?? null,
            bio: dto.bio ?? null,
            zoneIntervention: dto.zoneIntervention ?? [],
            latitude: lat,
            longitude: lng,
            actif: false,
          },
        });
        await this.walletsService.ensurePrestataireWallet(prestataire.id);
        const serviceIds =
          dto.serviceIds?.filter(
            (id) => typeof id === "string" && id.trim().length > 0,
          ) ?? [];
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
        }
        if (dto.documents && dto.documents.length > 0) {
          await this.ensureTypeDocumentsExist();
          for (const doc of dto.documents) {
            const typeDoc = await this.prisma.typeDocument.findUnique({
              where: { code: doc.typeCode },
            });
            if (typeDoc) {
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
                },
                update: {
                  fichierUrl: doc.fichierUrl,
                  nomFichier: doc.nomFichier ?? null,
                  statut: StatutDocument.EN_ATTENTE,
                },
              });
            }
          }
        }
        await this.attachReferral(user.id, sponsor?.id ?? null);
        const abonnement = await this.abonnementsService.grantEssaiGratuit(
          user.id,
        );
        const withProfile = await this.prisma.user.findUnique({
          where: { id: user.id },
          include: { prestataire: true },
        });
        const access_token = this.jwtService.sign(
          { sub: user.id, email: user.email, role: user.role },
          { expiresIn: "24h" },
        );
        const refresh_token = this.jwtService.sign(
          { sub: user.id, type: "refresh" },
          { expiresIn: "7d" },
        );
        return {
          access_token,
          refresh_token,
          user: this.sanitizeUser(withProfile!),
          abonnement,
        };
      }

      throw new ConflictException("Rôle non supporté");
    } catch (err: unknown) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        const raw = (err.meta as { target?: string | string[] } | undefined)
          ?.target;
        const targets = raw == null ? [] : Array.isArray(raw) ? raw : [raw];
        const hasEmail = targets.some(
          (f) => String(f).toLowerCase() === "email",
        );
        if (hasEmail) {
          throw new ConflictException(
            "Un compte existe déjà avec cet email. Connectez-vous ou utilisez une autre adresse.",
          );
        }
      }
      this.logger.error(
        "register() erreur:",
        err instanceof Error ? err.message : String(err),
      );
      if (err instanceof Error && err.stack) {
        this.logger.error(err.stack);
      }
      throw err;
    }
  }

  /**
   * Connexion : l'app mobile envoie souvent tout dans `telephone` (même une adresse e-mail).
   * Les numéros peuvent différer par espaces / indicatif : on compare les chiffres uniquement.
   */
  private normalizePhoneDigits(raw: string | undefined): string {
    if (!raw) return "";
    return raw.replace(/\D/g, "");
  }

  /** Même numéro avec ou sans indicatif (écart de 1 à 4 chiffres). */
  private phonesMatch(stored: string, submitted: string): boolean {
    if (!stored || !submitted) return false;
    if (stored === submitted) return true;
    const long = stored.length >= submitted.length ? stored : submitted;
    const short = stored.length >= submitted.length ? submitted : stored;
    const extra = long.length - short.length;
    return (
      short.length >= 8 && extra >= 1 && extra <= 4 && long.endsWith(short)
    );
  }

  /** Comptes dont le téléphone particulier ou prestataire correspond au numéro saisi. */
  private async findUsersByPhone(norm: string) {
    const [particuliers, prestataires] = await Promise.all([
      this.prisma.$queryRaw<{ user_id: string; telephone: string | null }[]>`
        SELECT user_id, telephone FROM particuliers
        WHERE ${this.matchingStoredPhone(norm)}
      `,
      this.prisma.$queryRaw<{ user_id: string; telephone: string | null }[]>`
        SELECT user_id, telephone FROM prestataires
        WHERE ${this.matchingStoredPhone(norm)}
      `,
    ]);

    const byUser = new Map<string, string>();
    for (const row of [...particuliers, ...prestataires]) {
      if (!row.user_id || byUser.has(row.user_id)) continue;
      byUser.set(row.user_id, row.telephone?.trim() || "");
    }
    if (!byUser.size) return [];

    const users = await this.prisma.user.findMany({
      where: { id: { in: [...byUser.keys()] } },
      select: { id: true, email: true },
    });
    return users.map((u) => ({
      userId: u.id,
      email: u.email,
      phone: byUser.get(u.id) || "",
    }));
  }

  private matchingStoredPhone(norm: string) {
    return Prisma.sql`(
      regexp_replace(COALESCE(telephone, ''), '[^0-9]', '', 'g') = ${norm}
      OR (
        length(regexp_replace(COALESCE(telephone, ''), '[^0-9]', '', 'g')) >= 8
        AND length(${norm}) >= 8
        AND abs(
          length(${norm}) - length(regexp_replace(COALESCE(telephone, ''), '[^0-9]', '', 'g'))
        ) BETWEEN 1 AND 4
        AND (
          ${norm} LIKE '%' || regexp_replace(COALESCE(telephone, ''), '[^0-9]', '', 'g')
          OR regexp_replace(COALESCE(telephone, ''), '[^0-9]', '', 'g') LIKE '%' || ${norm}
        )
      )
    )`;
  }

  /**
   * Même numéro autorisé entre un particulier et un prestataire ; interdit en doublon
   * au sein du même type de profil (table particuliers / prestataires).
   */
  private async assertNoDuplicateTelephoneForSameProfileType(
    telephone: string | undefined | null,
    role: Role,
  ): Promise<void> {
    const norm = this.normalizePhoneDigits(telephone ?? undefined);
    if (norm.length < 6) return;

    if (role === Role.PARTICULIER) {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM particuliers
        WHERE ${this.matchingStoredPhone(norm)}
        LIMIT 1
      `;
      if (rows.length > 0) {
        throw new ConflictException(
          "Un compte particulier existe déjà avec ce numéro de téléphone",
        );
      }
    } else if (role === Role.PRESTATAIRE) {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM prestataires
        WHERE ${this.matchingStoredPhone(norm)}
        LIMIT 1
      `;
      if (rows.length > 0) {
        throw new ConflictException(
          "Un compte prestataire existe déjà avec ce numéro de téléphone",
        );
      }
    }
  }

  private async findUserWithProfilesForLogin(dto: LoginDto) {
    const role = dto.role;
    const telephone = dto.telephone?.trim() || undefined;
    const email = dto.email?.trim().toLowerCase() || undefined;

    if (
      role === Role.ADMIN ||
      role === Role.ENTREPRISE ||
      role === Role.SUPERVISEUR
    ) {
      if (!email) return null;
      return this.prisma.user.findUnique({
        where: { email },
        include: {
          particulier: true,
          prestataire: true,
          entreprise: true,
          superviseur: true,
        },
      });
    }

    if (role !== Role.PARTICULIER && role !== Role.PRESTATAIRE) {
      throw new UnauthorizedException("Profil de connexion invalide");
    }
    if (!telephone) {
      throw new UnauthorizedException("Le numéro de téléphone est requis");
    }

    const norm = this.normalizePhoneDigits(telephone);
    if (norm.length < 8) {
      throw new UnauthorizedException("Numéro de téléphone invalide");
    }

    const table =
      role === Role.PARTICULIER
        ? Prisma.raw("particuliers")
        : Prisma.raw("prestataires");
    const rows = await this.prisma.$queryRaw<{ user_id: string }[]>(
      Prisma.sql`
        SELECT user_id::text
        FROM ${table}
        WHERE ${this.matchingStoredPhone(norm)}
        LIMIT 2
      `,
    );

    if (rows.length > 1) {
      throw new UnauthorizedException(
        "Plusieurs comptes existent pour ce numéro dans ce profil. Contactez le support.",
      );
    }
    if (rows.length === 0) return null;

    const userId = rows[0].user_id;

    return this.prisma.user.findUnique({
      where: { id: userId },
      include: { particulier: true, prestataire: true, entreprise: true },
    });
  }

  async login(dto: LoginDto) {
    if (!dto.role) {
      throw new UnauthorizedException("Profil requis");
    }
    const user = await this.findUserWithProfilesForLogin(dto);
    if (!user) {
      // Même message qu’un mauvais mot de passe (sécurité), mais log distinct pour le debug.
      this.logger.warn(
        `login échec: compte introuvable (role=${dto.role}, email=${dto.email?.trim().toLowerCase() || "—"}, tel=${dto.telephone ? "oui" : "non"})`,
      );
      throw new UnauthorizedException("Identifiant ou mot de passe incorrect");
    }
    const password = String(dto.password || "").trim();
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      this.logger.warn(
        `login échec: mot de passe incorrect (userId=${user.id}, role=${dto.role})`,
      );
      throw new UnauthorizedException("Identifiant ou mot de passe incorrect");
    }

    /**
     * Un compte = un seul profil. Le rôle demandé à la connexion doit
     * correspondre exactement à ce profil (pas de multi-profil / switch).
     */
    let sessionUser = user;
    this.assertExclusiveMetierProfile(sessionUser);

    if (dto.role === Role.ADMIN) {
      if (sessionUser.role !== Role.ADMIN) {
        throw new UnauthorizedException("Accès administrateur refusé.");
      }
    } else if (!this.roleMatchesExclusiveProfile(dto.role, sessionUser)) {
      if (dto.role === Role.PARTICULIER) {
        throw new UnauthorizedException(
          "Ce compte n'est pas un compte client. Connectez-vous avec le bon espace ou créez un compte particulier.",
        );
      }
      if (dto.role === Role.PRESTATAIRE) {
        throw new UnauthorizedException(
          "Ce compte n'est pas un compte prestataire. Connectez-vous avec le bon espace ou créez un compte professionnel.",
        );
      }
      if (dto.role === Role.ENTREPRISE) {
        throw new UnauthorizedException(
          "Ce compte n'a pas d'espace entreprise. Souscrivez à une offre avec un e-mail dédié.",
        );
      }
      if (dto.role === Role.SUPERVISEUR) {
        throw new UnauthorizedException(
          "Ce compte n'est pas un compte superviseur.",
        );
      }
      throw new UnauthorizedException("Profil de connexion invalide.");
    } else if (sessionUser.role !== dto.role) {
      await this.prisma.user.update({
        where: { id: sessionUser.id },
        data: { role: dto.role },
      });
      sessionUser = { ...sessionUser, role: dto.role };
    }

    if (sessionUser.role === Role.PRESTATAIRE) {
      this.assertPrestataireMayAuthenticate(sessionUser);
    }

    if (
      sessionUser.role === Role.ENTREPRISE &&
      (sessionUser as { entreprise?: { actif?: boolean } | null }).entreprise &&
      (sessionUser as { entreprise?: { actif?: boolean } | null }).entreprise
        ?.actif === false
    ) {
      throw new UnauthorizedException(
        "Votre espace entreprise est désactivé. Contactez le support.",
      );
    }

    if (
      sessionUser.role === Role.SUPERVISEUR &&
      (sessionUser as { superviseur?: { actif?: boolean } | null }).superviseur &&
      (sessionUser as { superviseur?: { actif?: boolean } | null }).superviseur
        ?.actif === false
    ) {
      throw new UnauthorizedException(
        "Votre compte superviseur est désactivé. Contactez l’administration.",
      );
    }

    if (
      sessionUser.role === Role.PARTICULIER &&
      sessionUser.particulier &&
      sessionUser.particulier.statut === ParticulierStatut.INACTIF
    ) {
      throw new UnauthorizedException(
        "Ce compte a été désactivé. Pour toute question, contactez le support.",
      );
    }

    try {
      await this.retention.onSignificantActivity(sessionUser.id, {
        reason: "login",
      });
    } catch (e) {
      this.logger.warn(
        `rétention login activity échouée userId=${sessionUser.id}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }

    const access_token = this.jwtService.sign(
      {
        sub: sessionUser.id,
        email: sessionUser.email,
        role: sessionUser.role,
      },
      { expiresIn: "24h" },
    );
    const refresh_token = this.jwtService.sign(
      { sub: sessionUser.id, type: "refresh" },
      { expiresIn: "7d" },
    );
    let abonnement: Awaited<
      ReturnType<AbonnementsService["getAbonnementCourant"]>
    > = null;
    if (sessionUser.role === Role.PRESTATAIRE) {
      try {
        const actif = Boolean(sessionUser.prestataire?.actif);
        abonnement = actif
          ? await this.abonnementsService.grantEssaiGratuit(sessionUser.id)
          : await this.abonnementsService.getAbonnementCourant(sessionUser.id);
      } catch {
        abonnement = null;
      }
    }
    return {
      access_token,
      refresh_token,
      user: this.sanitizeUser(sessionUser),
      abonnement,
    };
  }

  rejectLegacyForgotPassword(): never {
    throw new BadRequestException(
      "Ce flux n’est plus supporté. Demandez un code via /auth/forgot-password/request puis confirmez avec /auth/forgot-password/confirm.",
    );
  }

  async requestPasswordReset(dto: ForgotPasswordRequestDto) {
    const telephoneNorm = this.normalizePhoneDigits(dto.telephone);
    if (telephoneNorm.length < 8) {
      // Même message générique pour ne pas énumérer les comptes.
      return { success: true, message: PASSWORD_RESET_GENERIC_MSG };
    }

    const matches = await this.findUsersByPhone(telephoneNorm);
    if (!matches.length) {
      this.logger.warn(
        "Password reset: aucun compte avec ce téléphone, SMS non envoyé.",
      );
      return { success: true, message: PASSWORD_RESET_GENERIC_MSG };
    }

    const userIds = matches.map((m) => m.userId);
    // Invalide les challenges précédents non consommés.
    await this.prisma.passwordResetOtp.updateMany({
      where: { userId: { in: userIds }, consumedAt: null },
      data: { consumedAt: new Date() },
    });

    const code = String(randomInt(100_000, 1_000_000));
    const codeHash = await bcrypt.hash(code, 10);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    await this.prisma.passwordResetOtp.createMany({
      data: matches.map((m) => ({
        userId: m.userId,
        email: m.email,
        phoneNorm: telephoneNorm,
        codeHash,
        expiresAt,
      })),
    });

    const smsText = `Mille Services : votre code de réinitialisation est ${code}. Valable 10 minutes.`;
    const phoneForSms = matches[0].phone || dto.telephone;
    // Code envoyé uniquement par SMS, côté serveur.
    const smsOk = await this.sms.send(phoneForSms, smsText).catch(() => false);

    if (!smsOk) {
      this.logger.warn(
        `Password reset OTP non délivré (sms) pour ${userIds.length} compte(s)`,
      );
      if (process.env.NODE_ENV !== "production") {
        this.logger.warn(`[dev] OTP reset password: ${code}`);
      }
      // Le compte correspond : on dit que le SMS n'est pas parti, au lieu de faire croire à un envoi.
      throw new ServiceUnavailableException(
        "Le SMS n'a pas pu être envoyé. Réessayez dans un instant.",
      );
    }

    this.logger.log(
      `Password reset OTP envoyé par SMS pour ${userIds.length} compte(s)`,
    );
    return {
      success: true,
      message: "Un code a été envoyé par SMS.",
    };
  }

  async confirmPasswordReset(dto: ForgotPasswordConfirmDto) {
    const telephoneNorm = this.normalizePhoneDigits(dto.telephone);
    const code = String(dto.code || "").trim();
    const newPassword = String(dto.newPassword || "").trim();

    if (telephoneNorm.length < 8 || code.length !== 6 || newPassword.length < 8) {
      throw new BadRequestException("Code ou informations invalides");
    }

    const challenge = await this.prisma.passwordResetOtp.findFirst({
      where: {
        phoneNorm: telephoneNorm,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: "desc" },
    });

    if (!challenge) {
      throw new BadRequestException("Code invalide ou expiré");
    }

    if (challenge.attempts >= 5) {
      await this.prisma.passwordResetOtp.update({
        where: { id: challenge.id },
        data: { consumedAt: new Date() },
      });
      throw new BadRequestException("Trop de tentatives. Redemandez un code.");
    }

    const ok = await bcrypt.compare(code, challenge.codeHash);
    if (!ok) {
      await this.prisma.passwordResetOtp.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException("Code invalide ou expiré");
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    const matches = await this.findUsersByPhone(telephoneNorm);
    const userIds = matches.length
      ? matches.map((m) => m.userId)
      : [challenge.userId];
    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { id: { in: userIds } },
        data: { passwordHash },
      }),
      this.prisma.passwordResetOtp.updateMany({
        where: { phoneNorm: telephoneNorm, consumedAt: null },
        data: { consumedAt: new Date() },
      }),
    ]);

    return {
      success: true,
      message: "Mot de passe mis à jour avec succès",
    };
  }

  async refresh(refreshToken: string) {
    try {
      const payload = this.jwtService.verify<{
        sub: string;
        type?: string;
      }>(refreshToken);
      if (payload?.type !== "refresh") {
        throw new UnauthorizedException("Refresh token invalide");
      }
      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        include: { particulier: true, prestataire: true, entreprise: true },
      });
      if (!user) {
        throw new UnauthorizedException("Utilisateur introuvable");
      }
      this.assertExclusiveMetierProfile(user);
      if (
        user.role === Role.PARTICULIER &&
        user.particulier &&
        user.particulier.statut === ParticulierStatut.INACTIF
      ) {
        throw new UnauthorizedException(
          "Ce compte a été désactivé. Pour toute question, contactez le support.",
        );
      }
      if (user.role === Role.ENTREPRISE && user.entreprise?.actif === false) {
        throw new UnauthorizedException(
          "Votre espace entreprise est désactivé. Contactez le support.",
        );
      }
      this.assertPrestataireMayAuthenticate(user);
      const access_token = this.jwtService.sign(
        { sub: user.id, email: user.email, role: user.role },
        { expiresIn: "24h" },
      );
      const new_refresh_token = this.jwtService.sign(
        { sub: user.id, type: "refresh" },
        { expiresIn: "7d" },
      );
      let abonnement: Awaited<
        ReturnType<AbonnementsService["getAbonnementCourant"]>
      > = null;
      if (user.role === Role.PRESTATAIRE) {
        try {
          const actif = Boolean(user.prestataire?.actif);
          abonnement = actif
            ? await this.abonnementsService.grantEssaiGratuit(user.id)
            : await this.abonnementsService.getAbonnementCourant(user.id);
        } catch {
          abonnement = null;
        }
      }
      return {
        access_token,
        refresh_token: new_refresh_token,
        user: this.sanitizeUser(user),
        abonnement,
      };
    } catch {
      throw new UnauthorizedException("Refresh token expiré ou invalide");
    }
  }

  /**
   * Désactivation « suppression de compte » côté particulier : statut INACTIF (pas de DELETE).
   * Prestataire : `prestataires.actif = false` (comportement existant).
   */
  async deactivateAccount(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { prestataire: true, particulier: true },
    });
    if (!user) {
      throw new UnauthorizedException("Utilisateur introuvable");
    }

    if (user.role === Role.PARTICULIER) {
      const part = user.particulier;
      if (!part) {
        throw new BadRequestException("Profil particulier introuvable");
      }
      await this.prisma.particulier.update({
        where: { id: part.id },
        data: { statut: ParticulierStatut.INACTIF },
      });
      return {
        success: true,
        message:
          "Votre compte a été désactivé. Vous pouvez contacter le support pour toute réactivation.",
      };
    }

    if (user.role === Role.PRESTATAIRE) {
      if (!user.prestataire) {
        throw new BadRequestException("Profil prestataire introuvable");
      }
      await this.prisma.prestataire.update({
        where: { id: (user.prestataire as { id: string }).id },
        data: { actif: false },
      });
      return {
        success: true,
        message:
          "Votre compte prestataire a été désactivé. Pour une réactivation, contactez notre équipe.",
      };
    }

    throw new BadRequestException(
      "La désactivation n’est pas disponible pour ce type de compte.",
    );
  }

  /** Met à jour le profil particulier du compte connecté. */
  async updateParticulierProfile(userId: string, dto: UpdateParticulierDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { particulier: true },
    });
    if (!user) {
      throw new UnauthorizedException("Utilisateur introuvable");
    }
    const part = user.particulier;
    if (!part) {
      throw new BadRequestException("Profil particulier introuvable");
    }
    if (part.statut === ParticulierStatut.INACTIF) {
      throw new BadRequestException("Ce compte a été désactivé.");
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
    if (dto.nom !== undefined) {
      const nom = dto.nom.trim();
      if (!nom) {
        throw new BadRequestException("Le nom ne peut pas être vide");
      }
      data.nom = nom;
    }
    if (dto.prenom !== undefined) {
      data.prenom = dto.prenom.trim();
    }
    if (dto.telephone !== undefined) {
      data.telephone = dto.telephone.trim();
    }
    if (dto.adresse !== undefined) {
      data.adresse = dto.adresse.trim();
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

    const nextEmail = dto.email?.trim().toLowerCase();
    if (nextEmail && nextEmail !== user.email.toLowerCase()) {
      const taken = await this.prisma.user.findUnique({
        where: { email: nextEmail },
        select: { id: true },
      });
      if (taken && taken.id !== user.id) {
        throw new ConflictException("Un compte existe déjà avec cet email");
      }
      await this.prisma.user.update({
        where: { id: user.id },
        data: { email: nextEmail },
      });
    }

    if (Object.keys(data).length === 0 && !nextEmail) {
      throw new BadRequestException("Aucune donnée à mettre à jour");
    }

    const updated =
      Object.keys(data).length === 0
        ? part
        : await this.prisma.particulier.update({
            where: { id: part.id },
            data,
          });

    return {
      success: true,
      data: {
        id: updated.id,
        nom: updated.nom,
        prenom: updated.prenom,
        telephone: updated.telephone,
        adresse: updated.adresse,
        avatarUrl: updated.avatarUrl,
        email: nextEmail && nextEmail.length > 0 ? nextEmail : user.email,
        latitude:
          updated.latitude != null ? this.toNumber(updated.latitude) : null,
        longitude:
          updated.longitude != null ? this.toNumber(updated.longitude) : null,
      },
    };
  }

  /** Conversion multi-profil désactivée : un compte = un seul profil. */
  async becomePrestataire(_userId: string) {
    throw new ConflictException(
      "Impossible de convertir ce compte. Créez un compte prestataire distinct (autre e-mail / téléphone).",
    );
  }

  /** Conversion multi-profil désactivée : un compte = un seul profil. */
  async becomeParticulier(_userId: string) {
    throw new ConflictException(
      "Impossible de convertir ce compte. Créez un compte client distinct (autre e-mail / téléphone).",
    );
  }

  /** Catalogue types de documents prestataires. */
  private async ensureTypeDocumentsExist() {
    const { syncPrestataireTypeDocuments } = await import(
      "../prestataires/type-documents.catalog.js"
    );
    await syncPrestataireTypeDocuments(this.prisma);
  }

  private toNumber(value: unknown): number | null {
    if (value == null) return null;
    if (typeof value === "number" && !Number.isNaN(value)) return value;
    if (typeof value === "object" && value !== null && "toNumber" in value) {
      return (value as { toNumber: () => number }).toNumber();
    }
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
  }

  private async buildGeneratedEmailFromPhone(
    telephone: string,
    prefix = "prestataire",
  ): Promise<string> {
    const digits = telephone.replace(/\D/g, "");
    const seed = digits.length > 0 ? digits : Date.now().toString();
    let candidate = `${prefix}-${seed}@noemail.milleservices.local`;
    let index = 1;

    while (true) {
      const existing = await this.prisma.user.findUnique({
        where: { email: candidate },
        select: { id: true },
      });
      if (!existing) {
        return candidate;
      }
      candidate = `${prefix}-${seed}-${index}@noemail.milleservices.local`;
      index += 1;
    }
  }

  private async attachReferral(newUserId: string, sponsorId: string | null) {
    if (!sponsorId) return;
    try {
      await this.points.awardReferral(sponsorId, newUserId);
    } catch (error) {
      await this.prisma.user
        .delete({ where: { id: newUserId } })
        .catch(() => undefined);
      throw error;
    }
  }

  async listAdresses(userId: string) {
    const part = await this.requireParticulier(userId);
    await this.ensureProfileAddressListed(part);
    return {
      success: true,
      data: await this.readAdresses(part.id),
    };
  }

  async addAdresse(userId: string, dto: CreateAdresseDto) {
    const part = await this.requireParticulier(userId);
    const libelle = dto.libelle.trim();
    const coords = await this.coordsFor(libelle, dto.latitude, dto.longitude);
    const existing = await this.prisma.adresseEnregistree.findMany({
      where: { particulierId: part.id },
      select: { id: true, libelle: true },
    });
    const same = existing.find((row) => row.libelle.trim() === libelle);
    if (same) {
      return this.selectAdresse(userId, same.id);
    }
    const first = existing.length === 0;
    const created = await this.prisma.adresseEnregistree.create({
      data: {
        particulierId: part.id,
        libelle,
        latitude: coords.lat,
        longitude: coords.lng,
        principale: first,
      },
    });
    if (first) {
      await this.applyPrincipale(part.id, created.id, libelle, coords);
    }
    return {
      success: true,
      data: await this.readAdresses(part.id),
    };
  }

  async selectAdresse(userId: string, adresseId: string) {
    const part = await this.requireParticulier(userId);
    const row = await this.prisma.adresseEnregistree.findFirst({
      where: { id: adresseId, particulierId: part.id },
    });
    if (!row) {
      throw new NotFoundException("Adresse introuvable");
    }
    await this.applyPrincipale(
      part.id,
      row.id,
      row.libelle,
      {
        lat: this.toNumber(row.latitude),
        lng: this.toNumber(row.longitude),
      },
    );
    return {
      success: true,
      data: await this.readAdresses(part.id),
    };
  }

  private async requireParticulier(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { particulier: true },
    });
    const part = user?.particulier;
    if (!user || !part) {
      throw new UnauthorizedException("Profil particulier introuvable");
    }
    if (part.statut === ParticulierStatut.INACTIF) {
      throw new BadRequestException("Ce compte a été désactivé.");
    }
    return part;
  }

  private async ensureProfileAddressListed(part: {
    id: string;
    adresse: string | null;
    latitude: { toString(): string } | number | null;
    longitude: { toString(): string } | number | null;
  }) {
    const actuelle = (part.adresse ?? "").trim();
    const rows = await this.prisma.adresseEnregistree.findMany({
      where: { particulierId: part.id },
    });
    if (actuelle.length < 3) {
      if (rows.length > 0 && !rows.some((row) => row.principale)) {
        await this.prisma.adresseEnregistree.update({
          where: { id: rows[0].id },
          data: { principale: true },
        });
      }
      return;
    }
    const match = rows.find((row) => row.libelle.trim() === actuelle);
    if (!match) {
      await this.prisma.adresseEnregistree.updateMany({
        where: { particulierId: part.id },
        data: { principale: false },
      });
      await this.prisma.adresseEnregistree.create({
        data: {
          particulierId: part.id,
          libelle: actuelle,
          latitude: this.toNumber(part.latitude),
          longitude: this.toNumber(part.longitude),
          principale: true,
        },
      });
      return;
    }
    if (!match.principale) {
      await this.prisma.adresseEnregistree.updateMany({
        where: { particulierId: part.id },
        data: { principale: false },
      });
      await this.prisma.adresseEnregistree.update({
        where: { id: match.id },
        data: { principale: true },
      });
    }
  }

  private async applyPrincipale(
    particulierId: string,
    adresseId: string,
    libelle: string,
    coords: { lat: number | null; lng: number | null },
  ) {
    await this.prisma.adresseEnregistree.updateMany({
      where: { particulierId },
      data: { principale: false },
    });
    await this.prisma.adresseEnregistree.update({
      where: { id: adresseId },
      data: { principale: true },
    });
    await this.prisma.particulier.update({
      where: { id: particulierId },
      data: {
        adresse: libelle,
        latitude: coords.lat,
        longitude: coords.lng,
      },
    });
  }

  private async coordsFor(
    libelle: string,
    latitude?: number,
    longitude?: number,
  ) {
    if (
      latitude != null &&
      longitude != null &&
      !Number.isNaN(latitude) &&
      !Number.isNaN(longitude)
    ) {
      return { lat: latitude, lng: longitude };
    }
    try {
      const coords = await this.geocodingService.geocodeWithFallbacks(libelle);
      if (coords) return { lat: coords.lat, lng: coords.lng };
    } catch {
      // L'adresse reste enregistrée même si le géocodage échoue.
    }
    return { lat: null, lng: null };
  }

  private async readAdresses(particulierId: string) {
    const rows = await this.prisma.adresseEnregistree.findMany({
      where: { particulierId },
      orderBy: [{ principale: "desc" }, { createdAt: "asc" }],
    });
    return rows.map((row) => ({
      id: row.id,
      libelle: row.libelle,
      latitude: this.toNumber(row.latitude),
      longitude: this.toNumber(row.longitude),
      principale: row.principale,
    }));
  }

  private sanitizeUser(user: {
    id: string;
    email: string;
    role: Role;
    emailVerified: boolean;
    isAdministrateur?: boolean;
    displayName?: string | null;
    codeParrainage?: string | null;
    createdAt: Date;
    updatedAt: Date;
    particulier?: Record<string, unknown> | null;
    prestataire?: Record<string, unknown> | null;
    entreprise?: Record<string, unknown> | null;
    superviseur?: Record<string, unknown> | null;
  }) {
    const mapProfile = (p: Record<string, unknown> | null | undefined) => {
      if (!p) return undefined;
      const { latitude, longitude, nom, ...rest } = p;
      return {
        ...rest,
        ...(nom !== undefined
          ? { nom: collapseDuplicateNameTokens(String(nom ?? "")) }
          : {}),
        latitude: this.toNumber(latitude),
        longitude: this.toNumber(longitude),
      };
    };
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      isAdministrateur:
        user.role === Role.ADMIN ? Boolean(user.isAdministrateur) : false,
      displayName: user.displayName?.trim() || null,
      codeParrainage: user.codeParrainage ?? null,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      particulier: mapProfile(user.particulier),
      prestataire: mapProfile(user.prestataire),
      entreprise: user.entreprise
        ? {
            id: String(user.entreprise.id ?? ""),
            nom: String(user.entreprise.nom ?? ""),
            slug: String(user.entreprise.slug ?? ""),
            actif: Boolean(user.entreprise.actif),
            offreId: (user.entreprise.offreId as string | null | undefined) ?? null,
          }
        : undefined,
      superviseur: user.superviseur
        ? {
            id: String(user.superviseur.id ?? ""),
            displayName: String(user.superviseur.displayName ?? ""),
            telephone:
              (user.superviseur.telephone as string | null | undefined) ?? null,
            actif: Boolean(user.superviseur.actif),
            disponible:
              user.superviseur.disponible === undefined
                ? true
                : Boolean(user.superviseur.disponible),
            zones: Array.isArray(user.superviseur.zones)
              ? (user.superviseur.zones as string[])
              : [],
          }
        : undefined,
    };
  }
}
