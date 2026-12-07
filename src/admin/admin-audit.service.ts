import { Injectable, Logger } from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordHash",
  "password_hash",
  "token",
  "access_token",
  "refresh_token",
  "accessToken",
  "refreshToken",
  "secret",
  "authorization",
]);

type TargetInfo = {
  targetType: string | null;
  targetId: string | null;
};

type ActionContext = {
  method: string;
  path: string;
  params?: Record<string, string>;
  body?: unknown;
  targetType?: string | null;
  targetId?: string | null;
  /** Nom déjà résolu (ex. avant un DELETE). */
  targetName?: string | null;
};

@Injectable()
export class AdminAuditService {
  private readonly logger = new Logger(AdminAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  sanitize(value: unknown, depth = 0): unknown {
    if (depth > 4) return "[…]";
    if (value == null) return value;
    if (Array.isArray(value)) {
      return value.slice(0, 30).map((v) => this.sanitize(v, depth + 1));
    }
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (SENSITIVE_KEYS.has(k)) {
          out[k] = "[redacted]";
          continue;
        }
        out[k] = this.sanitize(v, depth + 1);
      }
      return out;
    }
    if (typeof value === "string" && value.length > 500) {
      return `${value.slice(0, 500)}…`;
    }
    return value;
  }

  private verb(method: string): string {
    const m = method.toUpperCase();
    if (m === "POST") return "Création";
    if (m === "PATCH" || m === "PUT") return "Modification";
    if (m === "DELETE") return "Suppression";
    return m;
  }

  private bodyObj(body: unknown): Record<string, unknown> {
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
    return {};
  }

  extractTarget(path: string, params: Record<string, string> | undefined): TargetInfo {
    const p = params ?? {};
    const id =
      p.id ||
      p.offreId ||
      p.serviceId ||
      p.abonnementId ||
      p.prestataireId ||
      p.documentId ||
      null;

    if (p.prestataireId && path.includes("documents")) {
      return { targetType: "prestataire", targetId: p.prestataireId };
    }
    if (p.prestataireId) {
      return { targetType: "prestataire", targetId: p.prestataireId };
    }
    if (!id) return { targetType: null, targetId: null };

    if (path.includes("souscriptions-entreprises"))
      return { targetType: "souscription_entreprise", targetId: id };
    if (path.includes("entreprises-comptes"))
      return { targetType: "entreprise", targetId: id };
    if (path.includes("entreprises-demandes"))
      return { targetType: "entreprise_demande", targetId: id };
    if (path.includes("offres-entreprises"))
      return { targetType: "offre_entreprise", targetId: id };
    if (path.includes("clients")) return { targetType: "client", targetId: id };
    if (path.includes("prestataires-internes"))
      return { targetType: "prestataire_interne", targetId: id };
    if (path.includes("prestataires"))
      return { targetType: "prestataire", targetId: id };
    if (path.includes("utilisateurs"))
      return { targetType: "utilisateur", targetId: id };
    if (path.includes("superviseurs"))
      return { targetType: "superviseur", targetId: id };
    if (path.includes("abonnements"))
      return { targetType: "abonnement", targetId: id };
    if (path.includes("offres")) return { targetType: "offre", targetId: id };
    if (path.includes("services")) return { targetType: "service", targetId: id };
    return { targetType: null, targetId: id };
  }

  /** Résout le nom métier d’une cible (à appeler avant un DELETE). */
  async resolveTargetName(
    targetType: string | null,
    targetId: string | null,
  ): Promise<string | null> {
    return this.resolveName(targetType, targetId);
  }

  private async resolveName(targetType: string | null, targetId: string | null) {
    if (!targetType || !targetId) return null;
    try {
      switch (targetType) {
        case "client": {
          const row = await this.prisma.particulier.findUnique({
            where: { id: targetId },
            select: { prenom: true, nom: true },
          });
          if (!row) return null;
          return `${row.prenom} ${row.nom}`.trim();
        }
        case "prestataire": {
          const row = await this.prisma.prestataire.findUnique({
            where: { id: targetId },
            select: { nom: true },
          });
          return row?.nom?.trim() || null;
        }
        case "entreprise": {
          const row = await this.prisma.entreprise.findUnique({
            where: { id: targetId },
            select: { nom: true },
          });
          return row?.nom?.trim() || null;
        }
        case "souscription_entreprise": {
          const row = await this.prisma.souscriptionEntreprise.findUnique({
            where: { id: targetId },
            select: {
              entrepriseNom: true,
              reference: true,
              entreprise: { select: { nom: true } },
            },
          });
          if (!row) return null;
          return (row.entreprise?.nom || row.entrepriseNom || row.reference).trim();
        }
        case "entreprise_demande": {
          const row = await this.prisma.entrepriseDemande.findUnique({
            where: { id: targetId },
            select: {
              titre: true,
              entreprise: { select: { nom: true } },
            },
          });
          if (!row) return null;
          const ent = row.entreprise?.nom?.trim();
          const titre = row.titre?.trim() || "Demande";
          return ent ? `${titre} (${ent})` : titre;
        }
        case "offre_entreprise": {
          const row = await this.prisma.offreEntreprise.findUnique({
            where: { id: targetId },
            select: { name: true },
          });
          return row?.name?.trim() || null;
        }
        case "offre": {
          const row = await this.prisma.offre.findUnique({
            where: { id: targetId },
            select: { libelle: true },
          });
          return row?.libelle?.trim() || null;
        }
        case "service": {
          const row = await this.prisma.service.findUnique({
            where: { id: targetId },
            select: { libelle: true },
          });
          return row?.libelle?.trim() || null;
        }
        case "utilisateur": {
          const row = await this.prisma.user.findUnique({
            where: { id: targetId },
            select: { displayName: true, email: true },
          });
          return row?.displayName?.trim() || row?.email || null;
        }
        case "superviseur": {
          const row = await this.prisma.superviseur.findUnique({
            where: { id: targetId },
            select: { displayName: true, email: true },
          });
          return row?.displayName?.trim() || row?.email || null;
        }
        case "prestataire_interne": {
          const row = await this.prisma.prestataireInterne.findUnique({
            where: { id: targetId },
            select: { displayName: true },
          });
          return row?.displayName?.trim() || null;
        }
        case "abonnement": {
          const row = await this.prisma.abonnement.findUnique({
            where: { id: targetId },
            select: {
              prestataire: { select: { nom: true } },
              offre: { select: { libelle: true } },
            },
          });
          if (!row) return null;
          const parts = [row.prestataire?.nom, row.offre?.libelle].filter(Boolean);
          return parts.join(" · ") || null;
        }
        default:
          return null;
      }
    } catch {
      return null;
    }
  }

  /** Libellé métier lisible, avec le nom de la cible quand possible. */
  async buildActionDescription(input: ActionContext): Promise<{
    action: string;
    targetType: string | null;
    targetId: string | null;
    targetName: string | null;
  }> {
    const method = input.method.toUpperCase();
    const path = input.path || "";
    const p = path.replace(/^\/+/, "");
    const params = input.params ?? {};
    const body = this.bodyObj(input.body);
    const extracted = this.extractTarget(path, params);
    const targetType = input.targetType ?? extracted.targetType;
    const targetId = input.targetId ?? extracted.targetId;
    const name =
      (input.targetName && String(input.targetName).trim()) ||
      (await this.resolveName(targetType, targetId));
    const v = this.verb(method);

    const named = (phrase: string) => {
      // Jamais d’identifiant technique : uniquement un nom métier.
      if (name?.trim()) return phrase.replaceAll("{name}", name.trim());
      // Sans nom résolu : reformulation indéfinie (pas de réf. / id).
      return phrase
        .replace(" du prestataire {name}", " d'un prestataire")
        .replace(" du client {name}", " d'un client")
        .replace(" du compte de l'entreprise {name}", " d'un compte entreprise")
        .replace(" de la souscription de l'entreprise {name}", " d'une souscription entreprise")
        .replace(" de l'entreprise {name}", " d'une entreprise")
        .replace(" de la demande entreprise {name}", " d'une demande entreprise")
        .replace(" du prestataire interne {name}", " d'un prestataire interne")
        .replace(" de l'abonnement de {name}", " d'un abonnement")
        .replace(" pour {name}", "")
        .replace(" {name}", "")
        .replace("{name}", "")
        .replace(/\s+/g, " ")
        .trim();
    };

    let action: string;

    if (p.includes("wallet/withdrawal-requests")) {
      action = `${v} d'une demande de retrait wallet`;
    } else if (p.includes("wallet/general/withdraw")) {
      action = "Retrait sur le wallet général";
    } else if (p.includes("souscriptions-entreprises")) {
      if (body.activer === true || body.statut === "ACTIVE") {
        action = named("Activation de la souscription de l'entreprise {name}");
      } else if (body.statut === "REFUSEE") {
        action = named("Refus de la souscription de l'entreprise {name}");
      } else if (body.statut === "EN_ETUDE") {
        action = named(
          "Passage en étude de la souscription de l'entreprise {name}",
        );
      } else {
        action = named("Modification de la souscription de l'entreprise {name}");
      }
    } else if (p.includes("entreprises-comptes") && p.includes("statut")) {
      action =
        body.actif === false || body.actif === "false"
          ? named("Désactivation du compte de l'entreprise {name}")
          : named("Activation du compte de l'entreprise {name}");
    } else if (p.includes("entreprises-comptes")) {
      action = named("Modification du compte de l'entreprise {name}");
    } else if (p.includes("entreprises-demandes")) {
      action = named("Modification de la demande entreprise {name}");
    } else if (p.includes("offres-entreprises")) {
      action = name
        ? `${v} de l'offre entreprise ${name}`
        : `${v} d'une offre entreprise`;
    } else if (p.includes("clients") && p.includes("statut")) {
      action =
        body.actif === false || body.actif === "false"
          ? named("Désactivation du client {name}")
          : named("Activation du client {name}");
    } else if (p.includes("clients")) {
      action =
        method === "DELETE"
          ? named("Suppression du client {name}")
          : named("Modification du client {name}");
    } else if (p.includes("prestataires") && p.includes("documents") && p.includes("validate")) {
      action = named("Validation d'un document du prestataire {name}");
    } else if (p.includes("prestataires") && p.includes("documents") && p.includes("reject")) {
      action = named("Refus d'un document du prestataire {name}");
    } else if (p.includes("prestataires") && p.includes("documents")) {
      action = named("Suppression d'un document du prestataire {name}");
    } else if (p.includes("prestataires") && p.includes("wallet")) {
      action = named("Modification du wallet du prestataire {name}");
    } else if (p.includes("prestataires") && p.includes("cadeaux")) {
      action = named("Distribution d'un cadeau points au prestataire {name}");
    } else if (p.includes("prestataires") && p.includes("actif")) {
      action =
        body.actif === false || body.actif === "false"
          ? named("Désactivation du prestataire {name}")
          : named("Activation du prestataire {name}");
    } else if (p.includes("prestataires-internes")) {
      action = name
        ? `${v} du prestataire interne ${name}`
        : `${v} d'un prestataire interne`;
    } else if (p.includes("prestataires")) {
      action =
        method === "DELETE"
          ? named("Suppression du prestataire {name}")
          : method === "POST"
            ? named("Création du prestataire {name}")
            : named("Modification du prestataire {name}");
    } else if (p.includes("utilisateurs")) {
      action = name
        ? `${v} de l'utilisateur backoffice ${name}`
        : `${v} d'un utilisateur backoffice`;
    } else if (p.includes("superviseurs")) {
      action = name
        ? `${v} du superviseur ${name}`
        : `${v} d'un superviseur`;
    } else if (p.includes("abonnements") && p.includes("enregistrer-paiement")) {
      action = named("Enregistrement d'un paiement d'abonnement pour {name}");
    } else if (p.includes("abonnements")) {
      action = named("Modification de l'abonnement de {name}");
    } else if (p.includes("offres")) {
      action = name ? `${v} de l'offre ${name}` : `${v} d'une offre`;
    } else if (p.includes("services") && p.includes("prestations")) {
      action = name
        ? `${v} des prestations du métier ${name}`
        : `${v} du catalogue de prestations`;
    } else if (p.includes("services")) {
      action = name ? `${v} du métier ${name}` : `${v} d'un métier`;
    } else if (p.includes("notifications/sms")) {
      action = "Envoi d'une campagne SMS";
    } else if (p.includes("notifications")) {
      action = `${v} d'une notification`;
    } else if (p.includes("app-versions")) {
      action = "Modification d'une version de l'application";
    } else if (p.includes("fx-rates")) {
      action = "Modification des taux de change";
    } else if (p.includes("commission-settings")) {
      action = "Modification des taux de commission";
    } else {
      action = `${v} dans le backoffice`;
    }

    // Création POST : parfois le nom est dans le body (pas encore d'id).
    if (!name && method === "POST") {
      const fromBody =
        (typeof body.nom === "string" && body.nom.trim()) ||
        (typeof body.name === "string" && body.name.trim()) ||
        (typeof body.libelle === "string" && body.libelle.trim()) ||
        (typeof body.entrepriseNom === "string" && body.entrepriseNom.trim()) ||
        (typeof body.prenom === "string" && typeof body.nom === "string"
          ? `${String(body.prenom).trim()} ${String(body.nom).trim()}`.trim()
          : "") ||
        null;
      if (fromBody && !action.includes(fromBody)) {
        if (p.includes("prestataires")) {
          action = `Création du prestataire ${fromBody}`;
        } else if (p.includes("clients")) {
          action = `Création du client ${fromBody}`;
        } else if (p.includes("offres-entreprises")) {
          action = `Création de l'offre entreprise ${fromBody}`;
        } else if (p.includes("offres")) {
          action = `Création de l'offre ${fromBody}`;
        } else if (p.includes("services")) {
          action = `Création du métier ${fromBody}`;
        }
      }
    }

    return {
      action,
      targetType,
      targetId,
      targetName: name,
    };
  }

  /** Ancien libellé générique (sans nom). */
  describeAction(method: string, path: string): string {
    // Conservé pour compat / fallback synchrone.
    return this.verb(method) + " dans le backoffice";
  }

  async log(input: {
    actorUserId?: string | null;
    actorEmail: string;
    actorDisplayName?: string | null;
    method: string;
    path: string;
    action?: string;
    targetType?: string | null;
    targetId?: string | null;
    targetName?: string | null;
    statusCode?: number | null;
    meta?: unknown;
    params?: Record<string, string>;
    body?: unknown;
  }) {
    try {
      const metaObj =
        input.meta && typeof input.meta === "object" && !Array.isArray(input.meta)
          ? (input.meta as Record<string, unknown>)
          : {};
      const params =
        input.params ||
        (metaObj.params && typeof metaObj.params === "object"
          ? (metaObj.params as Record<string, string>)
          : {});
      const body = input.body !== undefined ? input.body : metaObj.body;
      const cachedName =
        input.targetName ||
        (typeof metaObj.targetName === "string" ? metaObj.targetName : null);

      const rich = await this.buildActionDescription({
        method: input.method,
        path: input.path,
        params,
        body,
        targetType: input.targetType,
        targetId: input.targetId,
        targetName: cachedName,
      });

      await this.prisma.adminActionLog.create({
        data: {
          actorUserId: input.actorUserId ?? null,
          actorEmail: input.actorEmail,
          actorDisplayName: input.actorDisplayName ?? null,
          method: input.method.toUpperCase(),
          path: input.path,
          action: input.action ?? rich.action,
          targetType: rich.targetType,
          targetId: rich.targetId,
          statusCode: input.statusCode ?? null,
          meta: this.sanitize({
            ...metaObj,
            targetName: rich.targetName,
          }) as Prisma.InputJsonValue,
        },
      });
    } catch (e) {
      this.logger.warn(
        `Échec journalisation action admin: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  private looksGenericAction(action: string): boolean {
    const a = action.trim();
    // Anciens libellés sans nom d'entité.
    if (
      /^(Création|Modification|Suppression) (souscription|compte|client|prestataire|offre|métier|utilisateur|demande|document|wallet|abonnement)/i.test(
        a,
      )
    ) {
      return true;
    }
    if (/dans le backoffice$/i.test(a)) return true;
    // Pas encore de nom propre après "de/du/des/d'".
    return !/\b(de l'|du |de la |des |d'|de )[A-ZÀ-ÖØ-Þ0-9]/i.test(a);
  }

  async list(opts?: {
    page?: number;
    pageSize?: number;
    limit?: number;
    offset?: number;
    actorId?: string;
    actorUserId?: string;
    method?: string;
    q?: string;
    from?: string;
    to?: string;
  }) {
    const page = Math.max(Number(opts?.page ?? 1), 1);
    const pageSize = Math.min(
      Math.max(Number(opts?.pageSize ?? opts?.limit ?? 30), 1),
      100,
    );
    const take = pageSize;
    const skip =
      opts?.offset != null
        ? Math.max(Number(opts.offset), 0)
        : (page - 1) * pageSize;
    const q = opts?.q?.trim();
    const actorUserId = opts?.actorId?.trim() || opts?.actorUserId?.trim();
    const method = opts?.method?.trim()?.toUpperCase();

    const createdAt: Prisma.DateTimeFilter = {};
    if (opts?.from) {
      const d = new Date(opts.from);
      if (!Number.isNaN(d.getTime())) createdAt.gte = d;
    }
    if (opts?.to) {
      const d = new Date(opts.to);
      if (!Number.isNaN(d.getTime())) createdAt.lte = d;
    }

    const where: Prisma.AdminActionLogWhereInput = {
      // Historique métier : uniquement les actions réussies (2xx).
      statusCode: { gte: 200, lt: 300 },
      ...(actorUserId ? { actorUserId } : {}),
      ...(method ? { method } : {}),
      ...(Object.keys(createdAt).length ? { createdAt } : {}),
      ...(q
        ? {
            OR: [
              { actorEmail: { contains: q, mode: "insensitive" } },
              { actorDisplayName: { contains: q, mode: "insensitive" } },
              { action: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.adminActionLog.count({ where }),
      this.prisma.adminActionLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take,
        skip,
      }),
    ]);

    const items = await Promise.all(
      rows.map(async (r) => {
        let action = String(r.action || "")
          // Nettoie d’éventuelles anciennes refs techniques.
          .replace(/\s*\(réf\.\s*[^)]+\)\s*/gi, "")
          .replace(/\s+/g, " ")
          .trim();
        const meta =
          r.meta && typeof r.meta === "object" && !Array.isArray(r.meta)
            ? (r.meta as Record<string, unknown>)
            : {};
        const needsEnrich =
          this.looksGenericAction(action) ||
          /\(réf\./i.test(String(r.action || "")) ||
          /souscription entreprise|compte entreprise|client$|prestataire$/i.test(
            action,
          );

        if (needsEnrich) {
          const params =
            meta.params && typeof meta.params === "object"
              ? (meta.params as Record<string, string>)
              : r.targetId
                ? { id: r.targetId }
                : {};
          const rich = await this.buildActionDescription({
            method: r.method,
            path: r.path,
            params,
            body: meta.body,
            targetType: r.targetType,
            targetId: r.targetId,
            targetName:
              typeof meta.targetName === "string" ? meta.targetName : null,
          });
          if (rich.action && rich.action !== action) {
            action = rich.action;
            // Backfill silencieux pour les prochaines lectures.
            void this.prisma.adminActionLog
              .update({
                where: { id: r.id },
                data: {
                  action: rich.action,
                  targetType: rich.targetType,
                  targetId: rich.targetId,
                  meta: this.sanitize({
                    ...meta,
                    targetName: rich.targetName,
                  }) as Prisma.InputJsonValue,
                },
              })
              .catch(() => undefined);
          }
        }

        return {
          id: r.id,
          actorUserId: r.actorUserId,
          actorEmail: r.actorEmail,
          actorDisplayName: r.actorDisplayName,
          method: r.method,
          path: r.path,
          action,
          targetType: r.targetType,
          targetId: r.targetId,
          statusCode: r.statusCode,
          meta: r.meta,
          createdAt: r.createdAt.toISOString(),
        };
      }),
    );

    return {
      total,
      page,
      pageSize,
      items,
    };
  }
}
