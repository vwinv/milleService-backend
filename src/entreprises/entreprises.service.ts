import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import * as bcrypt from "bcrypt";
import { randomBytes, randomInt } from "crypto";
import {
  Prisma,
  Role,
  StatutEntrepriseDemande,
  StatutFactureEntreprise,
  StatutSouscriptionEntreprise,
} from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { PointsService } from "../points/points.service.js";
import { MailService } from "../mail/mail.service.js";
import { StripeService } from "../stripe/stripe.service.js";
import { SamirPayService } from "../samirpay/samirpay.service.js";
import { EntreprisesBillingService } from "./entreprises-billing.service.js";
import { CreerSouscriptionEntrepriseDto } from "./dto/creer-souscription.dto.js";
import { CreerEntrepriseSiteDto } from "./dto/creer-site.dto.js";
import { CreerEntrepriseDemandeDto } from "./dto/creer-demande.dto.js";
import { InitFactureStripeDto } from "./dto/init-facture-stripe.dto.js";
import { InitFactureSamirPayDto } from "./dto/init-facture-samirpay.dto.js";
import { collapseDuplicateNameTokens } from "../common/display-name.util.js";

/** Parcours public / admin (sans proposition ni contrat). */
const SOUSCRIPTION_STEPS: StatutSouscriptionEntreprise[] = [
  StatutSouscriptionEntreprise.RECUE,
  StatutSouscriptionEntreprise.EN_ETUDE,
  StatutSouscriptionEntreprise.ACTIVE,
];

const STEP_LABELS: Record<string, string> = {
  RECUE: "Demande reçue",
  EN_ETUDE: "Étude en cours",
  ACTIVE: "Offre active",
};

const STEP_MESSAGES: Record<StatutSouscriptionEntreprise, string> = {
  RECUE:
    "Votre demande est bien reçue. Un conseiller va l'étudier sous 48 h ouvrées.",
  EN_ETUDE:
    "Un conseiller étudie vos besoins et peut vous appeler pour préciser vos sites.",
  PROPOSITION:
    "Un conseiller étudie vos besoins et peut vous appeler pour préciser vos sites.",
  CONTRAT:
    "Un conseiller étudie vos besoins et peut vous appeler pour préciser vos sites.",
  ACTIVE:
    "Votre offre est active : connectez-vous à l'espace entreprise.",
  REFUSEE: "Cette demande a été clôturée. Contactez-nous pour en savoir plus.",
};

/** Anciens statuts PROPOSITION / CONTRAT → traités comme EN_ETUDE. */
function normalizeSouscriptionStatut(
  statut: StatutSouscriptionEntreprise,
): StatutSouscriptionEntreprise {
  if (
    statut === StatutSouscriptionEntreprise.PROPOSITION ||
    statut === StatutSouscriptionEntreprise.CONTRAT
  ) {
    return StatutSouscriptionEntreprise.EN_ETUDE;
  }
  return statut;
}

@Injectable()
export class EntreprisesService {
  private readonly logger = new Logger(EntreprisesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly points: PointsService,
    private readonly mail: MailService,
    private readonly stripe: StripeService,
    private readonly samirpay: SamirPayService,
    private readonly billing: EntreprisesBillingService,
  ) {}

  private asStringArray(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.map((v) => String(v));
  }

  private formatPriceLabel(price: Prisma.Decimal | null): string {
    if (price == null) return "Sur devis";
    const n = Number(price);
    return n.toLocaleString("fr-FR").replace(/\u202f/g, " ");
  }

  private mapOffre(o: {
    id: string;
    code: string;
    name: string;
    tag: string | null;
    featured: boolean;
    price: Prisma.Decimal | null;
    unit: string;
    description: string;
    cta: string;
    included: unknown;
    conditions: unknown;
    advantages: unknown;
    ordre: number;
    actif?: boolean;
  }) {
    const priceNum = o.price == null ? null : Number(o.price);
    return {
      id: o.code,
      dbId: o.id,
      code: o.code,
      name: o.name,
      tag: o.tag ?? "",
      featured: o.featured,
      price: priceNum,
      priceLabel: this.formatPriceLabel(o.price),
      unit: o.unit,
      desc: o.description,
      description: o.description,
      cta: o.cta,
      included: this.asStringArray(o.included),
      conditions: this.asStringArray(o.conditions),
      advantages: this.asStringArray(o.advantages),
      ordre: o.ordre,
      actif: o.actif ?? true,
    };
  }

  async listOffresPubliques() {
    const [offres, comparaison] = await Promise.all([
      this.prisma.offreEntreprise.findMany({
        where: { actif: true },
        orderBy: [{ ordre: "asc" }, { createdAt: "asc" }],
      }),
      this.prisma.offreEntrepriseComparaison.findMany({
        orderBy: { ordre: "asc" },
      }),
    ]);
    return {
      items: offres.map((o) => this.mapOffre(o)),
      comparaison: comparaison.map((c) => ({
        libelle: c.libelle,
        valeurs: this.asStringArray(c.valeurs),
      })),
    };
  }

  async ensureCatalogSeeded() {
    const count = await this.prisma.offreEntreprise.count();
    if (count === 0) {
      await this.seedDefaultCatalog();
      return;
    }
    await this.syncOffrePrestationWording();
  }

  /** Aligne le wording quota : prestations (pas demandes). */
  private async syncOffrePrestationWording() {
    const rewrite = (s: string) =>
      s
        .replace(/Demandes de prestation illimitées/gi, "Prestations illimitées")
        .replace(
          /(\d+)\s*demandes?\s+de\s+prestation\s+par\s+mois/gi,
          "$1 prestations par mois",
        )
        .replace(/demandes?\s+de\s+prestation/gi, "prestations")
        .replace(/Demandes ce mois/gi, "Prestations ce mois")
        .replace(/demandes par mois/gi, "prestations par mois");

    const offers = await this.prisma.offreEntreprise.findMany({
      select: { id: true, code: true, included: true },
    });
    for (const o of offers) {
      const included = Array.isArray(o.included)
        ? (o.included as string[])
        : [];
      let next = included.map(rewrite);
      const hasQuotaLine = next.some((x) =>
        /prestations?\s+par\s+mois|Prestations illimitées/i.test(x),
      );
      if (!hasQuotaLine) {
        if (o.code === "ess") next = ["5 prestations par mois", ...next];
        else if (o.code === "pro") next = ["12 prestations par mois", ...next];
        else if (o.code === "sur") next = ["Prestations illimitées", ...next];
      }
      const changed =
        next.length !== included.length ||
        next.some((v, i) => v !== included[i]);
      if (changed) {
        await this.prisma.offreEntreprise.update({
          where: { id: o.id },
          data: { included: next },
        });
      }
    }

    const cmpRows = await this.prisma.offreEntrepriseComparaison.findMany();
    for (const row of cmpRows) {
      if (/demandes?\s+de\s+prestation/i.test(row.libelle)) {
        await this.prisma.offreEntrepriseComparaison.update({
          where: { id: row.id },
          data: { libelle: "Nombre de prestations par mois" },
        });
      }
    }
    const hasPrestaRow = cmpRows.some(
      (r) =>
        /Nombre de prestations/i.test(r.libelle) ||
        /demandes?\s+de\s+prestation/i.test(r.libelle),
    );
    if (!hasPrestaRow) {
      await this.prisma.offreEntrepriseComparaison.create({
        data: {
          libelle: "Nombre de prestations par mois",
          valeurs: ["5", "12", "Illimitées"],
          ordre: 0,
        },
      });
    }
  }

  async seedDefaultCatalog() {
    const defaults = [
      {
        code: "ess",
        name: "Essentiel",
        tag: "Petites structures",
        featured: false,
        price: 75000,
        unit: "FCFA HT / mois",
        description:
          "L'entretien régulier de vos bureaux et un dépannage technique chaque mois, sans vous en occuper.",
        cta: "Choisir l'offre Essentiel",
        included: [
          "5 prestations par mois",
          "Ménage des bureaux 2 fois par semaine",
          "1 intervention technique par mois (électricité ou plomberie)",
          "Assistance 24h/7 par téléphone",
          "Facture mensuelle unique",
        ],
        conditions: [
          "Engagement 3 mois, puis sans engagement",
          "1 site, jusqu'à 150 m²",
          "Interventions en plus : tarif prestataire −10 %",
        ],
        advantages: [
          "Prestataires vérifiés",
          "Paiement par virement ou Wave Business",
        ],
        ordre: 1,
      },
      {
        code: "pro",
        name: "Pro",
        tag: "Le plus choisi",
        featured: true,
        price: 180000,
        unit: "FCFA HT / mois",
        description:
          "Pour les entreprises avec plusieurs sites : entretien, maintenance et un gestionnaire qui suit tout pour vous.",
        cta: "Choisir l'offre Pro",
        included: [
          "12 prestations par mois",
          "Ménage 3 fois par semaine",
          "3 interventions techniques par mois",
          "Entretien de la climatisation chaque trimestre",
          "Espace entreprise : sites et collaborateurs illimités",
          "Gestionnaire de compte dédié",
        ],
        conditions: [
          "Engagement 6 mois",
          "Jusqu'à 3 sites",
          "Interventions en plus : tarif prestataire −15 %",
        ],
        advantages: [
          "Intervention sous 24 h garantie",
          "Rapport mensuel des prestations",
          "Prestataires attitrés par site",
        ],
        ordre: 2,
      },
      {
        code: "sur",
        name: "Sur mesure",
        tag: "Grands comptes",
        featured: false,
        price: null as number | null,
        unit: "selon vos sites et besoins",
        description:
          "Une offre construite avec vous pour vos sites, vos horaires et vos exigences de service.",
        cta: "Demander un devis",
        included: [
          "Prestations illimitées",
          "Toutes les prestations Mille Services",
          "Planning d'intervention sur mesure",
          "Sécurité : vidéosurveillance et serrurerie",
          "Équipe de prestataires dédiée",
        ],
        conditions: [
          "Engagement 12 mois",
          "Nombre de sites illimité",
          "Conditions de paiement négociées",
        ],
        advantages: [
          "Intervention d'urgence en moins de 4 h",
          "Reporting et tableau de bord personnalisés",
          "Facturation par site ou par service",
        ],
        ordre: 3,
      },
    ];

    for (const d of defaults) {
      await this.prisma.offreEntreprise.upsert({
        where: { code: d.code },
        create: {
          code: d.code,
          name: d.name,
          tag: d.tag,
          featured: d.featured,
          price: d.price,
          unit: d.unit,
          description: d.description,
          cta: d.cta,
          included: d.included,
          conditions: d.conditions,
          advantages: d.advantages,
          ordre: d.ordre,
          actif: true,
        },
        update: {
          name: d.name,
          tag: d.tag,
          featured: d.featured,
          price: d.price,
          unit: d.unit,
          description: d.description,
          cta: d.cta,
          included: d.included,
          conditions: d.conditions,
          advantages: d.advantages,
          ordre: d.ordre,
          actif: true,
        },
      });
    }

    const cmpCount = await this.prisma.offreEntrepriseComparaison.count();
    if (cmpCount === 0) {
      const rows: Array<{ libelle: string; valeurs: string[]; ordre: number }> =
        [
          {
            libelle: "Nombre de prestations par mois",
            valeurs: ["5", "12", "Illimitées"],
            ordre: 1,
          },
          {
            libelle: "Ménage des bureaux",
            valeurs: ["2×/semaine", "3×/semaine", "Sur mesure"],
            ordre: 2,
          },
          {
            libelle: "Interventions techniques incluses",
            valeurs: ["1/mois", "3/mois", "Illimitées"],
            ordre: 3,
          },
          {
            libelle: "Entretien climatisation",
            valeurs: ["—", "Trimestriel", "Sur mesure"],
            ordre: 4,
          },
          {
            libelle: "Nombre de sites",
            valeurs: ["1", "Jusqu'à 3", "Illimité"],
            ordre: 5,
          },
          {
            libelle: "Espace entreprise et collaborateurs",
            valeurs: ["✓", "✓ illimités", "✓ illimités"],
            ordre: 6,
          },
          {
            libelle: "Gestionnaire de compte dédié",
            valeurs: ["—", "✓", "✓"],
            ordre: 7,
          },
          {
            libelle: "Délai d'intervention garanti",
            valeurs: ["—", "24 h", "4 h"],
            ordre: 8,
          },
          {
            libelle: "Remise sur les interventions en plus",
            valeurs: ["−10 %", "−15 %", "Négociée"],
            ordre: 9,
          },
          {
            libelle: "Engagement",
            valeurs: ["3 mois", "6 mois", "12 mois"],
            ordre: 10,
          },
        ];
      await this.prisma.offreEntrepriseComparaison.createMany({
        data: rows.map((r) => ({
          libelle: r.libelle,
          valeurs: r.valeurs,
          ordre: r.ordre,
        })),
      });
    }
  }

  private async nextReference(): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `SOUS-${year}-`;
    const last = await this.prisma.souscriptionEntreprise.findFirst({
      where: { reference: { startsWith: prefix } },
      orderBy: { reference: "desc" },
      select: { reference: true },
    });
    let next = 140;
    if (last?.reference) {
      const n = Number(last.reference.slice(prefix.length));
      if (Number.isFinite(n)) next = n + 1;
    }
    return `${prefix}${String(next).padStart(4, "0")}`;
  }

  /**
   * Un e-mail ne peut servir qu’à un seul profil.
   * Autorisé : nouvel e-mail, ou compte déjà purement ENTREPRISE.
   * Refusé : client, prestataire, admin, superviseur, ou compte mixte.
   */
  private async assertEmailDisponiblePourEspaceEntreprise(emailRaw: string) {
    const email = String(emailRaw || "")
      .trim()
      .toLowerCase();
    if (!email || !email.includes("@")) {
      throw new BadRequestException("E-mail invalide");
    }

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      include: {
        particulier: true,
        prestataire: true,
        entreprise: true,
        superviseur: true,
      },
    });

    if (!existingUser) {
      return { email, existingUser: null as null };
    }

    const isClientOrPrestataire =
      !!existingUser.particulier ||
      !!existingUser.prestataire ||
      existingUser.role === Role.PARTICULIER ||
      existingUser.role === Role.PRESTATAIRE;

    if (isClientOrPrestataire) {
      throw new BadRequestException(
        `Cet e-mail (${email}) est déjà utilisé pour un compte client ou prestataire. Utilisez un e-mail professionnel dédié à l'espace entreprise.`,
      );
    }

    if (
      existingUser.superviseur ||
      existingUser.role === Role.ADMIN ||
      existingUser.role === Role.SUPERVISEUR
    ) {
      throw new BadRequestException(
        `Cet e-mail (${email}) est déjà utilisé par un compte interne. Utilisez un autre e-mail pour l'espace entreprise.`,
      );
    }

    if (existingUser.entreprise || existingUser.role === Role.ENTREPRISE) {
      return { email, existingUser };
    }

    throw new BadRequestException(
      `Un compte existe déjà pour ${email}. Un utilisateur ne peut avoir qu'un seul profil : utilisez un autre e-mail pour l'espace entreprise.`,
    );
  }

  async checkEmailDisponiblePourSouscription(emailRaw?: string) {
    const email = String(emailRaw || "")
      .trim()
      .toLowerCase();
    if (!email || !email.includes("@")) {
      return {
        available: false,
        email,
        message: "Saisissez un e-mail professionnel valide.",
      };
    }
    try {
      await this.assertEmailDisponiblePourEspaceEntreprise(email);
      return {
        available: true,
        email,
        message: "E-mail disponible pour l’espace entreprise.",
      };
    } catch (error) {
      let message =
        "Cet e-mail ne peut pas être utilisé. Choisissez une autre adresse.";
      if (error instanceof BadRequestException) {
        const response = error.getResponse();
        if (typeof response === "string" && response.trim()) {
          message = response;
        } else if (
          response &&
          typeof response === "object" &&
          "message" in response
        ) {
          const raw = (response as { message?: string | string[] }).message;
          if (Array.isArray(raw) && raw.length) message = String(raw[0]);
          else if (typeof raw === "string" && raw.trim()) message = raw;
        }
      }
      return { available: false, email, message };
    }
  }

  async creerSouscription(dto: CreerSouscriptionEntrepriseDto) {
    await this.ensureCatalogSeeded();
    const code = dto.offreCode.trim().toLowerCase();
    const offre = await this.prisma.offreEntreprise.findFirst({
      where: { code, actif: true },
    });
    if (!offre) throw new BadRequestException("Offre introuvable");

    if (dto.accepteContact === false) {
      throw new BadRequestException(
        "Vous devez accepter d'être contacté pour envoyer la demande.",
      );
    }

    const { email } = await this.assertEmailDisponiblePourEspaceEntreprise(
      dto.email,
    );

    const reference = await this.nextReference();
    const created = await this.prisma.souscriptionEntreprise.create({
      data: {
        reference,
        offreId: offre.id,
        entrepriseNom: dto.entrepriseNom.trim(),
        secteur: dto.secteur?.trim() || null,
        representant: dto.representant.trim(),
        fonction: dto.fonction?.trim() || null,
        email,
        telephone: dto.telephone.trim(),
        adresse: dto.adresse?.trim() || null,
        info: dto.info?.trim() || null,
        accepteContact: dto.accepteContact ?? true,
        statut: StatutSouscriptionEntreprise.RECUE,
      },
      include: { offre: true },
    });

    void this.mail
      .sendSouscriptionRecue({
        to: created.email,
        representant: created.representant,
        entrepriseNom: created.entrepriseNom,
        offreName: created.offre.name,
        reference: created.reference,
      })
      .catch((e) =>
        this.logger.warn(
          `E-mail souscription non envoyé (${created.reference}): ${
            e instanceof Error ? e.message : String(e)
          }`,
        ),
      );

    return this.mapSouscription(created);
  }

  private mapSouscription(s: {
    id: string;
    reference: string;
    entrepriseNom: string;
    secteur: string | null;
    representant: string;
    fonction: string | null;
    email: string;
    telephone: string;
    adresse: string | null;
    info: string | null;
    statut: StatutSouscriptionEntreprise;
    createdAt: Date;
    updatedAt: Date;
    entrepriseId: string | null;
    offre: {
      id: string;
      code: string;
      name: string;
      price: Prisma.Decimal | null;
      unit: string;
    };
  }) {
    const displayStatut = normalizeSouscriptionStatut(s.statut);
    const stepIndex = SOUSCRIPTION_STEPS.indexOf(displayStatut);
    return {
      id: s.id,
      reference: s.reference,
      entrepriseNom: s.entrepriseNom,
      secteur: s.secteur ?? "",
      representant: s.representant,
      fonction: s.fonction ?? "",
      email: s.email,
      telephone: s.telephone,
      adresse: s.adresse ?? "",
      info: s.info ?? "",
      statut: displayStatut,
      stepIndex: stepIndex < 0 ? -1 : stepIndex,
      message: STEP_MESSAGES[displayStatut],
      offre: {
        code: s.offre.code,
        name: s.offre.name,
        priceLabel: this.formatPriceLabel(s.offre.price),
        unit: s.offre.unit,
      },
      entrepriseId: s.entrepriseId,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      timeline: SOUSCRIPTION_STEPS.map((st, i) => ({
        statut: st,
        label: STEP_LABELS[st] || st,
        done:
          s.statut === StatutSouscriptionEntreprise.REFUSEE
            ? false
            : stepIndex >= i,
        current:
          s.statut !== StatutSouscriptionEntreprise.REFUSEE &&
          displayStatut === st,
      })),
    };
  }

  async getSouscriptionByReference(reference: string) {
    const ref = reference.trim().toUpperCase();
    const row = await this.prisma.souscriptionEntreprise.findUnique({
      where: { reference: ref },
      include: { offre: true },
    });
    if (!row) throw new NotFoundException("Demande introuvable");
    return this.mapSouscription(row);
  }

  async getSouscriptionAdmin(id: string) {
    const row = await this.prisma.souscriptionEntreprise.findUnique({
      where: { id },
      include: { offre: true },
    });
    if (!row) throw new NotFoundException("Souscription introuvable");
    return this.mapSouscription(row);
  }

  async listSouscriptionsAdmin(statut?: string) {
    const where: Prisma.SouscriptionEntrepriseWhereInput = {};
    if (statut && statut !== "all") {
      where.statut = statut as StatutSouscriptionEntreprise;
    }
    const rows = await this.prisma.souscriptionEntreprise.findMany({
      where,
      include: { offre: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    return { items: rows.map((r) => this.mapSouscription(r)) };
  }

  async updateSouscriptionStatut(
    id: string,
    statut: StatutSouscriptionEntreprise,
  ) {
    const existing = await this.prisma.souscriptionEntreprise.findUnique({
      where: { id },
      include: { offre: true },
    });
    if (!existing) throw new NotFoundException("Souscription introuvable");
    if (statut === StatutSouscriptionEntreprise.ACTIVE) {
      return this.activerSouscription(id);
    }
    const updated = await this.prisma.souscriptionEntreprise.update({
      where: { id },
      data: { statut },
      include: { offre: true },
    });
    return this.mapSouscription(updated);
  }

  async updateSouscriptionContactAdmin(
    id: string,
    body: {
      email?: string;
      telephone?: string;
      representant?: string;
      fonction?: string;
    },
  ) {
    const existing = await this.prisma.souscriptionEntreprise.findUnique({
      where: { id },
      select: { id: true, statut: true },
    });
    if (!existing) throw new NotFoundException("Souscription introuvable");
    if (existing.statut === StatutSouscriptionEntreprise.ACTIVE) {
      throw new BadRequestException(
        "Impossible de modifier le contact d’une souscription déjà active.",
      );
    }

    const data: {
      email?: string;
      telephone?: string;
      representant?: string;
      fonction?: string | null;
    } = {};

    if (body.email !== undefined) {
      const { email } = await this.assertEmailDisponiblePourEspaceEntreprise(
        body.email,
      );
      data.email = email;
    }
    if (body.telephone !== undefined) {
      const telephone = String(body.telephone || "").trim();
      if (!telephone) throw new BadRequestException("Téléphone invalide");
      data.telephone = telephone;
    }
    if (body.representant !== undefined) {
      const representant = String(body.representant || "").trim();
      if (!representant) throw new BadRequestException("Représentant invalide");
      data.representant = representant;
    }
    if (body.fonction !== undefined) {
      data.fonction = String(body.fonction || "").trim() || null;
    }

    if (!Object.keys(data).length) {
      return this.getSouscriptionAdmin(id);
    }

    const updated = await this.prisma.souscriptionEntreprise.update({
      where: { id },
      data,
      include: { offre: true },
    });
    return this.mapSouscription(updated);
  }

  private generateTempPassword(): string {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let out = "";
    for (let i = 0; i < 10; i += 1) {
      out += alphabet[randomInt(alphabet.length)];
    }
    return `${out}${randomBytes(1).toString("hex")}`;
  }

  async activerSouscription(id: string) {
    const sub = await this.prisma.souscriptionEntreprise.findUnique({
      where: { id },
      include: { offre: true, entreprise: true },
    });
    if (!sub) throw new NotFoundException("Souscription introuvable");

    if (
      sub.statut === StatutSouscriptionEntreprise.ACTIVE &&
      sub.entrepriseId
    ) {
      return {
        souscription: this.mapSouscription(sub),
        temporaryPassword: null as string | null,
        message: "Espace entreprise déjà actif.",
      };
    }

    let temporaryPassword: string | null = null;
    let entrepriseId = sub.entrepriseId;

    if (!entrepriseId) {
      const { email, existingUser } =
        await this.assertEmailDisponiblePourEspaceEntreprise(sub.email);

      if (existingUser?.entreprise) {
        entrepriseId = existingUser.entreprise.id;
        const slug = await this.ensureUniqueEntrepriseSlug(
          sub.entrepriseNom,
          entrepriseId,
        );
        await this.prisma.entreprise.update({
          where: { id: entrepriseId },
          data: {
            nom: sub.entrepriseNom,
            slug,
            secteur: sub.secteur,
            telephone: sub.telephone,
            adresse: sub.adresse,
            emailContact: email,
            representant: sub.representant,
            fonction: sub.fonction,
            offreId: sub.offreId,
            dateDebut: new Date(),
            dateFin: new Date(
              new Date().getFullYear(),
              new Date().getMonth() + 1,
              0,
            ),
            servicesSuspended: false,
            remindedJ10At: null,
            actif: true,
          },
        });
        if (existingUser.role !== Role.ENTREPRISE) {
          await this.prisma.user.update({
            where: { id: existingUser.id },
            data: { role: Role.ENTREPRISE },
          });
        }
      } else if (existingUser) {
        const slug = await this.ensureUniqueEntrepriseSlug(sub.entrepriseNom);
        const entreprise = await this.prisma.entreprise.create({
          data: {
            userId: existingUser.id,
            nom: sub.entrepriseNom,
            slug,
            secteur: sub.secteur,
            telephone: sub.telephone,
            adresse: sub.adresse,
            emailContact: email,
            representant: sub.representant,
            fonction: sub.fonction,
            offreId: sub.offreId,
            dateDebut: new Date(),
            dateFin: new Date(
              new Date().getFullYear(),
              new Date().getMonth() + 1,
              0,
            ),
            servicesSuspended: false,
            actif: true,
          },
        });
        if (existingUser.role !== Role.ENTREPRISE) {
          await this.prisma.user.update({
            where: { id: existingUser.id },
            data: { role: Role.ENTREPRISE },
          });
        }
        entrepriseId = entreprise.id;
      } else {
        temporaryPassword = this.generateTempPassword();
        const passwordHash = await bcrypt.hash(temporaryPassword, 10);
        const slug = await this.ensureUniqueEntrepriseSlug(sub.entrepriseNom);
        const user = await this.prisma.user.create({
          data: {
            email,
            passwordHash,
            role: Role.ENTREPRISE,
            emailVerified: true,
            codeParrainage: await this.points.generateCode(),
            entreprise: {
              create: {
                nom: sub.entrepriseNom,
                slug,
                secteur: sub.secteur,
                telephone: sub.telephone,
                adresse: sub.adresse,
                emailContact: email,
                representant: sub.representant,
                fonction: sub.fonction,
                offreId: sub.offreId,
                dateDebut: new Date(),
                dateFin: new Date(
                  new Date().getFullYear(),
                  new Date().getMonth() + 1,
                  0,
                ),
                servicesSuspended: false,
                actif: true,
              },
            },
          },
          include: { entreprise: true },
        });
        entrepriseId = user.entreprise!.id;
      }
    }

    const updated = await this.prisma.souscriptionEntreprise.update({
      where: { id },
      data: {
        statut: StatutSouscriptionEntreprise.ACTIVE,
        entrepriseId,
      },
      include: { offre: true, entreprise: true },
    });

    // Première facture + blocage des demandes tant que le paiement n’est pas fait
    if (entrepriseId) {
      await this.billing.syncEntrepriseBilling(entrepriseId);
      const open = await this.prisma.factureEntreprise.count({
        where: {
          entrepriseId,
          statut: {
            in: [
              StatutFactureEntreprise.EN_ATTENTE,
              StatutFactureEntreprise.PARTIELLE,
              StatutFactureEntreprise.EN_RETARD,
            ],
          },
        },
      });
      if (open > 0) {
        await this.prisma.entreprise.update({
          where: { id: entrepriseId },
          data: { servicesSuspended: true },
        });
      }
    }

    const espaceSlug = updated.entreprise?.slug ?? null;

    void this.mail
      .sendCompteEntrepriseOuvert({
        to: updated.email,
        representant: updated.representant,
        entrepriseNom: updated.entrepriseNom,
        offreName: updated.offre.name,
        temporaryPassword,
        espaceSlug,
      })
      .catch((e) =>
        this.logger.warn(
          `E-mail ouverture compte non envoyé (${updated.reference}): ${
            e instanceof Error ? e.message : String(e)
          }`,
        ),
      );

    return {
      souscription: this.mapSouscription(updated),
      temporaryPassword,
      slug: espaceSlug,
      loginPath: espaceSlug
        ? `/espace-entreprise/${espaceSlug}/login`
        : "/espace-entreprise/login",
      message: temporaryPassword
        ? "Espace entreprise créé. Un e-mail d’accès a été envoyé au client (mot de passe temporaire inclus)."
        : "Souscription activée. Un e-mail de confirmation a été envoyé au client.",
    };
  }

  async listOffresAdmin() {
    await this.ensureCatalogSeeded();
    const rows = await this.prisma.offreEntreprise.findMany({
      orderBy: [{ ordre: "asc" }, { createdAt: "asc" }],
    });
    return { items: rows.map((o) => this.mapOffre(o)) };
  }

  private slugifyOffreCode(raw: string): string {
    return raw
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  }

  private slugifyEntreprise(raw: string): string {
    return (
      raw
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "entreprise"
    );
  }

  private async ensureUniqueEntrepriseSlug(
    base: string,
    excludeId?: string,
  ): Promise<string> {
    let slug = this.slugifyEntreprise(base);
    for (let i = 0; i < 30; i += 1) {
      const candidate = i === 0 ? slug : `${slug}-${i + 1}`;
      const existing = await this.prisma.entreprise.findUnique({
        where: { slug: candidate },
        select: { id: true },
      });
      if (!existing || (excludeId && existing.id === excludeId)) {
        return candidate;
      }
    }
    return `${slug}-${Date.now()}`;
  }

  private async ensureUniqueOffreEntrepriseCode(
    base: string,
    excludeId?: string,
  ): Promise<string> {
    let code = this.slugifyOffreCode(base) || `offre-${Date.now()}`;
    for (let i = 0; i < 20; i += 1) {
      const candidate = i === 0 ? code : `${code}-${i + 1}`;
      const existing = await this.prisma.offreEntreprise.findUnique({
        where: { code: candidate },
        select: { id: true },
      });
      if (!existing || (excludeId && existing.id === excludeId)) {
        return candidate;
      }
    }
    return `${code}-${Date.now()}`;
  }

  private parseLines(value?: string[] | string | null): string[] {
    if (Array.isArray(value)) {
      return value.map((v) => String(v).trim()).filter(Boolean);
    }
    if (typeof value === "string") {
      return value
        .split(/\r?\n|;/)
        .map((v) => v.trim())
        .filter(Boolean);
    }
    return [];
  }

  async createOffreAdmin(body: {
    code?: string;
    name?: string;
    tag?: string;
    featured?: boolean;
    price?: number | null;
    unit?: string;
    description?: string;
    cta?: string;
    included?: string[] | string;
    conditions?: string[] | string;
    advantages?: string[] | string;
    ordre?: number;
    actif?: boolean;
  }) {
    const name = (body.name ?? "").trim();
    if (!name) throw new BadRequestException("Nom requis");

    const description = (body.description ?? "").trim();
    if (!description) throw new BadRequestException("Description requise");

    const rawCode = (body.code ?? "").trim() || name;
    const code = await this.ensureUniqueOffreEntrepriseCode(rawCode);

    let price: number | null = null;
    if (body.price !== undefined && body.price !== null) {
      const n = Number(body.price);
      if (!Number.isFinite(n) || n < 0) {
        throw new BadRequestException("Prix invalide");
      }
      price = n;
    }

    const created = await this.prisma.offreEntreprise.create({
      data: {
        code,
        name,
        tag: body.tag?.trim() || null,
        featured: Boolean(body.featured),
        price,
        unit: (body.unit ?? "FCFA HT / mois").trim() || "FCFA HT / mois",
        description,
        cta: (body.cta ?? `Choisir l'offre ${name}`).trim(),
        included: this.parseLines(body.included),
        conditions: this.parseLines(body.conditions),
        advantages: this.parseLines(body.advantages),
        ordre: Number.isFinite(Number(body.ordre)) ? Number(body.ordre) : 0,
        actif: body.actif !== false,
      },
    });
    return this.mapOffre(created);
  }

  async updateOffreAdmin(
    id: string,
    body: {
      code?: string;
      name?: string;
      tag?: string;
      featured?: boolean;
      price?: number | null;
      unit?: string;
      description?: string;
      cta?: string;
      included?: string[] | string;
      conditions?: string[] | string;
      advantages?: string[] | string;
      actif?: boolean;
      ordre?: number;
    },
  ) {
    const existing = await this.prisma.offreEntreprise.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException("Offre introuvable");

    const data: Prisma.OffreEntrepriseUpdateInput = {};
    if (body.code != null) {
      const nextCode = await this.ensureUniqueOffreEntrepriseCode(
        body.code.trim() || existing.code,
        existing.id,
      );
      data.code = nextCode;
    }
    if (body.name != null) data.name = body.name.trim();
    if (body.tag != null) data.tag = body.tag.trim() || null;
    if (body.featured != null) data.featured = body.featured;
    if (body.price !== undefined) {
      data.price =
        body.price == null || Number.isNaN(Number(body.price))
          ? null
          : Number(body.price);
    }
    if (body.unit != null) data.unit = body.unit.trim();
    if (body.description != null) data.description = body.description.trim();
    if (body.cta != null) data.cta = body.cta.trim();
    if (body.included != null) data.included = this.parseLines(body.included);
    if (body.conditions != null) {
      data.conditions = this.parseLines(body.conditions);
    }
    if (body.advantages != null) {
      data.advantages = this.parseLines(body.advantages);
    }
    if (body.actif != null) data.actif = body.actif;
    if (body.ordre != null && Number.isFinite(body.ordre)) data.ordre = body.ordre;

    const updated = await this.prisma.offreEntreprise.update({
      where: { id },
      data,
    });
    return this.mapOffre(updated);
  }

  private async getEntrepriseForUser(userId: string) {
    const entreprise = await this.prisma.entreprise.findUnique({
      where: { userId },
      include: {
        offre: true,
        _count: { select: { sites: true, demandes: true } },
      },
    });
    if (!entreprise || !entreprise.actif) {
      throw new NotFoundException("Espace entreprise introuvable ou inactif");
    }
    return entreprise;
  }

  async changePasswordEntreprise(
    userId: string,
    currentPassword?: string,
    newPassword?: string,
  ) {
    await this.getEntrepriseForUser(userId);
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

  async getMonEspace(userId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const activityFrom = new Date(now.getFullYear(), now.getMonth() - 6, 1);

    const [
      demandesRecentes,
      enAttente,
      enCours,
      terminees,
      monthRows,
      activityRows,
    ] = await Promise.all([
      this.prisma.entrepriseDemande.findMany({
        where: { entrepriseId: e.id },
        orderBy: { createdAt: "desc" },
        take: 8,
        include: this.siteInclude(),
      }),
      this.prisma.entrepriseDemande.count({
        where: {
          entrepriseId: e.id,
          statut: StatutEntrepriseDemande.EN_ATTENTE,
        },
      }),
      this.prisma.entrepriseDemande.count({
        where: {
          entrepriseId: e.id,
          statut: StatutEntrepriseDemande.EN_COURS,
        },
      }),
      this.prisma.entrepriseDemande.count({
        where: {
          entrepriseId: e.id,
          statut: StatutEntrepriseDemande.TERMINEE,
        },
      }),
      this.prisma.entrepriseDemande.findMany({
        where: {
          entrepriseId: e.id,
          createdAt: { gte: monthStart },
          statut: { not: StatutEntrepriseDemande.ANNULEE },
        },
        select: { prestations: true, description: true },
      }),
      this.prisma.entrepriseDemande.findMany({
        where: {
          entrepriseId: e.id,
          createdAt: { gte: activityFrom },
        },
        select: { createdAt: true, prestations: true, description: true },
      }),
    ]);

    const ceMoisCount = monthRows.reduce(
      (sum, r) => sum + this.prestationsCount(r),
      0,
    );

    const activiteMensuelle: Array<{ key: string; label: string; count: number }> =
      [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = d
        .toLocaleDateString("fr-FR", { month: "short" })
        .replace(".", "");
      const count = activityRows
        .filter(
          (r) =>
            r.createdAt.getFullYear() === d.getFullYear() &&
            r.createdAt.getMonth() === d.getMonth(),
        )
        .reduce((sum, r) => sum + this.prestationsCount(r), 0);
      activiteMensuelle.push({ key, label, count });
    }

    const quotaMax = this.offreQuotaMax(e.offre?.code);
    const billing = await this.billing.getBillingSnapshot(e.id);

    return {
      id: e.id,
      nom: e.nom,
      slug: e.slug,
      secteur: e.secteur ?? "",
      telephone: e.telephone ?? "",
      adresse: e.adresse ?? "",
      emailContact: e.emailContact ?? "",
      representant: e.representant ?? "",
      fonction: e.fonction ?? "",
      dateDebut: e.dateDebut?.toISOString() ?? null,
      dateFin: billing.dateFin ?? e.dateFin?.toISOString() ?? null,
      offre: e.offre ? this.mapOffre(e.offre) : null,
      quota: {
        used: ceMoisCount,
        max: quotaMax,
      },
      stats: {
        sites: e._count.sites,
        demandes: e._count.demandes,
        enAttente,
        enCours,
        terminees,
        ceMois: ceMoisCount,
      },
      activiteMensuelle,
      finances: {
        facturesEnAttente: billing.openFactures,
        montantDu: billing.montantDu,
        facturesEnRetard: billing.overdueFactures,
        montantPaye: billing.montantPaye,
        paiementsCount: billing.paiementsCount,
      },
      billing: {
        servicesSuspended: billing.servicesSuspended,
        paymentRequired: billing.paymentRequired,
        canCreateDemandes: billing.canCreateDemandes,
        daysLeft: billing.daysLeft,
        showRenewalBanner: billing.showRenewalBanner,
        bannerMessage: billing.bannerMessage,
        bannerTone: billing.bannerTone,
      },
      demandesRecentes: demandesRecentes.map((d) => this.mapDemande(d)),
    };
  }

  private parsePrestationsList(
    raw: unknown,
    description?: string | null,
  ): string[] {
    if (Array.isArray(raw)) {
      return raw
        .map((x) => String(x || "").trim())
        .filter(Boolean);
    }
    if (typeof raw === "string" && raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return parsed
            .map((x) => String(x || "").trim())
            .filter(Boolean);
        }
      } catch {
        /* ignore */
      }
    }
    const fromDesc = (description || "").match(
      /^Prestations\s*:\s*(.+)$/im,
    );
    if (fromDesc?.[1]) {
      return fromDesc[1]
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    }
    return [];
  }

  /** Une demande compte au moins 1 prestation (intervention de base). */
  private prestationsCount(d: {
    prestations?: unknown;
    description?: string | null;
  }) {
    const list = this.parsePrestationsList(d.prestations, d.description);
    return Math.max(1, list.length);
  }

  private offreQuotaMax(code?: string | null) {
    if (code === "ess") return 5;
    if (code === "pro") return 12;
    return null;
  }

  private parseDemandeMeta(description?: string | null) {
    const text = description || "";
    const dateSouhaitee =
      text.match(/^Date souhaitée\s*:\s*(.+)$/im)?.[1]?.trim() || null;
    const instructions = text
      .split("\n")
      .filter(
        (line) =>
          line.trim() &&
          !/^Date souhaitée\s*:/i.test(line) &&
          !/^Prestations\s*:/i.test(line) &&
          !/^Contact\s*:/i.test(line) &&
          !/^Pièces jointes\s*:/i.test(line) &&
          !/^Accès\s*:/i.test(line),
      )
      .join("\n")
      .trim();
    return { dateSouhaitee, instructions };
  }

  private mapDemande(d: {
    id: string;
    titre: string;
    description: string | null;
    serviceType: string | null;
    prestations?: unknown;
    statut: StatutEntrepriseDemande;
    superviseurId?: string | null;
    superviseurNom?: string | null;
    prestataireNom?: string | null;
    prestataireId?: string | null;
    prestataireInterneId?: string | null;
    createdAt: Date;
    updatedAt: Date;
    siteId: string | null;
    site?: {
      id: string;
      nom: string;
      adresse?: string | null;
      contact?: string | null;
      telephone?: string | null;
      acces?: string | null;
    } | null;
    superviseur?: { id: string; displayName: string } | null;
    prestataire?: { id: string; nom: string } | null;
    prestataireInterne?: { id: string; displayName: string } | null;
  }) {
    const prestations = this.parsePrestationsList(
      d.prestations,
      d.description,
    );
    const meta = this.parseDemandeMeta(d.description);
    const prestataireNom =
      d.prestataireNom?.trim() ||
      (d.prestataire?.nom ? collapseDuplicateNameTokens(d.prestataire.nom) : null) ||
      null;
    return {
      id: d.id,
      titre: d.titre,
      description: d.description ?? "",
      serviceType: d.serviceType ?? "",
      prestations,
      prestationsCount: Math.max(1, prestations.length),
      dateSouhaitee: meta.dateSouhaitee,
      instructions: meta.instructions,
      statut: d.statut,
      siteId: d.siteId,
      siteNom: d.site?.nom ?? null,
      siteAdresse: d.site?.adresse ?? "",
      siteContact: d.site?.contact ?? "",
      siteTelephone: d.site?.telephone ?? "",
      siteAcces: d.site?.acces ?? "",
      superviseurId: d.superviseurId ?? null,
      superviseurNom:
        d.superviseur?.displayName?.trim() ||
        d.superviseurNom?.trim() ||
        null,
      prestataireId: d.prestataireId ?? d.prestataire?.id ?? null,
      prestataireInterneId: d.prestataireInterneId ?? null,
      prestataireNom:
        d.prestataireInterne?.displayName?.trim() ||
        prestataireNom,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    };
  }

  private mapSite(s: {
    id: string;
    nom: string;
    adresse: string | null;
    ville: string | null;
    contact: string | null;
    telephone: string | null;
    acces: string | null;
    actif: boolean;
    createdAt: Date;
  }) {
    return {
      id: s.id,
      nom: s.nom,
      adresse: s.adresse ?? "",
      ville: s.ville ?? "",
      contact: s.contact ?? "",
      telephone: s.telephone ?? "",
      acces: s.acces ?? "",
      actif: s.actif,
      createdAt: s.createdAt.toISOString(),
    };
  }

  async listSites(userId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const sites = await this.prisma.entrepriseSite.findMany({
      where: { entrepriseId: e.id, actif: true },
      orderBy: { createdAt: "asc" },
    });
    return { items: sites.map((s) => this.mapSite(s)) };
  }

  async createSite(userId: string, dto: CreerEntrepriseSiteDto) {
    const e = await this.getEntrepriseForUser(userId);
    const site = await this.prisma.entrepriseSite.create({
      data: {
        entrepriseId: e.id,
        nom: dto.nom.trim(),
        adresse: dto.adresse?.trim() || null,
        ville: dto.ville?.trim() || null,
        contact: dto.contact?.trim() || null,
        telephone: dto.telephone?.trim() || null,
        acces: dto.acces?.trim() || null,
      },
    });
    return this.mapSite(site);
  }

  async updateSite(
    userId: string,
    siteId: string,
    dto: CreerEntrepriseSiteDto,
  ) {
    const e = await this.getEntrepriseForUser(userId);
    const existing = await this.prisma.entrepriseSite.findFirst({
      where: { id: siteId, entrepriseId: e.id },
    });
    if (!existing) throw new NotFoundException("Site introuvable");
    const site = await this.prisma.entrepriseSite.update({
      where: { id: siteId },
      data: {
        nom: dto.nom.trim(),
        adresse: dto.adresse?.trim() || null,
        ville: dto.ville?.trim() || null,
        contact: dto.contact?.trim() || null,
        telephone: dto.telephone?.trim() || null,
        acces: dto.acces?.trim() || null,
      },
    });
    return this.mapSite(site);
  }

  async deleteSite(userId: string, siteId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const existing = await this.prisma.entrepriseSite.findFirst({
      where: { id: siteId, entrepriseId: e.id },
    });
    if (!existing) throw new NotFoundException("Site introuvable");
    await this.prisma.entrepriseSite.update({
      where: { id: siteId },
      data: { actif: false },
    });
    return { ok: true };
  }

  private siteInclude() {
    return {
      site: {
        select: {
          id: true,
          nom: true,
          adresse: true,
          contact: true,
          telephone: true,
          acces: true,
        },
      },
    } as const;
  }

  async listDemandes(userId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const rows = await this.prisma.entrepriseDemande.findMany({
      where: { entrepriseId: e.id },
      orderBy: { createdAt: "desc" },
      include: this.siteInclude(),
    });
    return { items: rows.map((d) => this.mapDemande(d)) };
  }

  async getDemande(userId: string, demandeId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const row = await this.prisma.entrepriseDemande.findFirst({
      where: { id: demandeId, entrepriseId: e.id },
      include: this.siteInclude(),
    });
    if (!row) throw new NotFoundException("Demande introuvable");
    return this.mapDemande(row);
  }

  async createDemande(userId: string, dto: CreerEntrepriseDemandeDto) {
    const e = await this.getEntrepriseForUser(userId);
    const billing = await this.billing.getBillingSnapshot(e.id);
    if (!billing.canCreateDemandes) {
      throw new BadRequestException(
        "Payer votre abonnement pour commencer à utiliser nos services. Votre facture est disponible dans Facturation.",
      );
    }
    if (dto.siteId) {
      const site = await this.prisma.entrepriseSite.findFirst({
        where: { id: dto.siteId, entrepriseId: e.id },
      });
      if (!site) throw new BadRequestException("Site introuvable");
    }

    const prestations = (dto.prestations || [])
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    const need = Math.max(1, prestations.length);
    const quotaMax = this.offreQuotaMax(e.offre?.code);
    if (quotaMax != null) {
      const monthStart = new Date(
        new Date().getFullYear(),
        new Date().getMonth(),
        1,
      );
      const monthRows = await this.prisma.entrepriseDemande.findMany({
        where: {
          entrepriseId: e.id,
          createdAt: { gte: monthStart },
          statut: { not: StatutEntrepriseDemande.ANNULEE },
        },
        select: { prestations: true, description: true },
      });
      const used = monthRows.reduce(
        (sum, r) => sum + this.prestationsCount(r),
        0,
      );
      if (used + need > quotaMax) {
        throw new BadRequestException(
          `Quota insuffisant : ${need} prestation${need > 1 ? "s" : ""} demandée${need > 1 ? "s" : ""}, il vous en reste ${Math.max(0, quotaMax - used)} ce mois.`,
        );
      }
    }

    const created = await this.prisma.entrepriseDemande.create({
      data: {
        entrepriseId: e.id,
        siteId: dto.siteId || null,
        titre: dto.titre.trim(),
        description: dto.description?.trim() || null,
        serviceType: dto.serviceType?.trim() || null,
        prestations,
      },
      include: this.siteInclude(),
    });
    return this.mapDemande(created);
  }

  async updateDemandeStatut(
    userId: string,
    demandeId: string,
    statut: StatutEntrepriseDemande,
  ) {
    const e = await this.getEntrepriseForUser(userId);
    const existing = await this.prisma.entrepriseDemande.findFirst({
      where: { id: demandeId, entrepriseId: e.id },
    });
    if (!existing) throw new NotFoundException("Demande introuvable");
    const updated = await this.prisma.entrepriseDemande.update({
      where: { id: demandeId },
      data: { statut },
      include: this.siteInclude(),
    });
    return this.mapDemande(updated);
  }

  async listEntreprisesAdmin() {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const rows = await this.prisma.entreprise.findMany({
      include: {
        offre: true,
        user: { select: { email: true } },
        _count: { select: { sites: true, demandes: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const ids = rows.map((e) => e.id);
    const [monthRows, openFactures] = await Promise.all([
      ids.length
        ? this.prisma.entrepriseDemande.findMany({
            where: {
              entrepriseId: { in: ids },
              createdAt: { gte: monthStart },
              statut: { not: StatutEntrepriseDemande.ANNULEE },
            },
            select: {
              entrepriseId: true,
              prestations: true,
              description: true,
            },
          })
        : Promise.resolve([]),
      ids.length
        ? this.prisma.factureEntreprise.findMany({
            where: {
              entrepriseId: { in: ids },
              statut: {
                in: [
                  StatutFactureEntreprise.EN_ATTENTE,
                  StatutFactureEntreprise.PARTIELLE,
                  StatutFactureEntreprise.EN_RETARD,
                ],
              },
            },
            select: {
              entrepriseId: true,
              amountTtc: true,
              amountPaid: true,
            },
          })
        : Promise.resolve([]),
    ]);

    const demandesCeMoisById = new Map<string, number>();
    for (const row of monthRows) {
      const prev = demandesCeMoisById.get(row.entrepriseId) ?? 0;
      demandesCeMoisById.set(
        row.entrepriseId,
        prev + this.prestationsCount(row),
      );
    }
    const resteAPayerById = new Map<string, number>();
    for (const f of openFactures) {
      const prev = resteAPayerById.get(f.entrepriseId) ?? 0;
      resteAPayerById.set(
        f.entrepriseId,
        prev + Math.max(0, Math.round(Number(f.amountTtc) - Number(f.amountPaid))),
      );
    }

    const items = rows.map((e) => {
      const quotaMax = this.offreQuotaMax(e.offre?.code);
      let statut: "Actif" | "Suspendu" | "Désactivé" = "Actif";
      if (!e.actif) statut = "Désactivé";
      else if (e.servicesSuspended) statut = "Suspendu";
      return {
        id: e.id,
        nom: e.nom,
        slug: e.slug,
        email: e.user.email,
        secteur: e.secteur ?? "",
        telephone: e.telephone ?? "",
        representant: e.representant ?? "",
        actif: e.actif,
        servicesSuspended: e.servicesSuspended,
        statut,
        offre: e.offre ? this.mapOffre(e.offre) : null,
        sites: e._count.sites,
        demandes: e._count.demandes,
        demandesCeMois: demandesCeMoisById.get(e.id) ?? 0,
        quotaMax,
        resteAPayer: resteAPayerById.get(e.id) ?? 0,
        createdAt: e.createdAt.toISOString(),
      };
    });

    const stats = {
      total: items.length,
      actifs: items.filter((i) => i.statut === "Actif").length,
      suspendues: items.filter((i) => i.statut === "Suspendu").length,
      desactivees: items.filter((i) => i.statut === "Désactivé").length,
    };

    return { stats, items };
  }

  async getEntrepriseDetailAdmin(id: string) {
    const e = await this.prisma.entreprise.findUnique({
      where: { id },
      include: {
        offre: true,
        user: { select: { email: true } },
        sites: { orderBy: { createdAt: "asc" } },
        demandes: {
          include: this.siteInclude(),
          orderBy: { createdAt: "desc" },
          take: 100,
        },
      },
    });
    if (!e) throw new NotFoundException("Entreprise introuvable");

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [billing, factures, payments, demandesTotal, terminees, monthRows] =
      await Promise.all([
        this.billing.getBillingSnapshot(e.id),
        this.billing.listFactures(e.id),
        this.billing.listPaiements(e.id),
        this.prisma.entrepriseDemande.count({
          where: { entrepriseId: e.id },
        }),
        this.prisma.entrepriseDemande.count({
          where: {
            entrepriseId: e.id,
            statut: StatutEntrepriseDemande.TERMINEE,
          },
        }),
        this.prisma.entrepriseDemande.findMany({
          where: {
            entrepriseId: e.id,
            createdAt: { gte: monthStart },
            statut: { not: StatutEntrepriseDemande.ANNULEE },
          },
          select: { prestations: true, description: true },
        }),
      ]);

    const demandesCeMois = monthRows.reduce(
      (sum, r) => sum + this.prestationsCount(r),
      0,
    );
    const quotaMax = this.offreQuotaMax(e.offre?.code);
    const totalFacture = factures.reduce(
      (sum, f) => sum + Math.round(Number(f.amountTtc ?? 0)),
      0,
    );
    let statut: "Actif" | "Suspendu" | "Désactivé" = "Actif";
    if (!e.actif) statut = "Désactivé";
    else if (e.servicesSuspended) statut = "Suspendu";

    const historique: Array<{
      at: string;
      label: string;
      type: string;
    }> = [
      {
        at: e.createdAt.toISOString(),
        label: "Compte entreprise créé",
        type: "compte",
      },
      ...payments.map((p) => ({
        at: p.date,
        label: `Paiement ${p.method} · ${Math.round(Number(p.amt))} F`,
        type: "paiement",
      })),
      ...factures.map((f) => ({
        at: f.issuedAt,
        label: `Facture ${f.reference} · ${f.periodLabel}`,
        type: "facture",
      })),
      ...e.demandes.slice(0, 30).map((d) => ({
        at: d.createdAt.toISOString(),
        label: `Demande « ${d.titre} » · ${d.statut}`,
        type: "demande",
      })),
    ].sort((a, b) => +new Date(b.at) - +new Date(a.at));

    return {
      id: e.id,
      nom: e.nom,
      slug: e.slug,
      secteur: e.secteur ?? "",
      adresse: e.adresse ?? "",
      telephone: e.telephone ?? "",
      emailContact: e.emailContact ?? "",
      email: e.user.email,
      representant: e.representant ?? "",
      fonction: e.fonction ?? "",
      ninea: "",
      actif: e.actif,
      servicesSuspended: e.servicesSuspended,
      statut,
      createdAt: e.createdAt.toISOString(),
      dateDebut: e.dateDebut?.toISOString() ?? null,
      dateFin: billing.dateFin ?? e.dateFin?.toISOString() ?? null,
      offre: e.offre ? this.mapOffre(e.offre) : null,
      quota: { used: demandesCeMois, max: quotaMax },
      sites: e.sites.map((s) => this.mapSite(s)),
      demandes: e.demandes.map((d) => this.mapDemande(d)),
      factures,
      payments,
      stats: {
        demandes: demandesTotal,
        terminees,
        sites: e.sites.length,
        factures: factures.length,
      },
      finances: {
        totalFacture,
        montantPaye: billing.montantPaye,
        resteAPayer: billing.montantDu,
      },
      historique,
    };
  }

  async updateEntrepriseAdmin(
    id: string,
    body: {
      nom?: string;
      secteur?: string;
      adresse?: string;
      telephone?: string;
      emailContact?: string;
      representant?: string;
      fonction?: string;
    },
  ) {
    const existing = await this.prisma.entreprise.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Entreprise introuvable");
    const data: Prisma.EntrepriseUpdateInput = {};
    if (body.nom != null) data.nom = body.nom.trim();
    if (body.secteur != null) data.secteur = body.secteur.trim() || null;
    if (body.adresse != null) data.adresse = body.adresse.trim() || null;
    if (body.telephone != null) data.telephone = body.telephone.trim() || null;
    if (body.emailContact != null) {
      data.emailContact = body.emailContact.trim() || null;
    }
    if (body.representant != null) {
      data.representant = body.representant.trim() || null;
    }
    if (body.fonction != null) data.fonction = body.fonction.trim() || null;
    await this.prisma.entreprise.update({ where: { id }, data });
    return this.getEntrepriseDetailAdmin(id);
  }

  async updateEntrepriseStatutAdmin(
    id: string,
    body: { actif?: boolean; servicesSuspended?: boolean },
  ) {
    const existing = await this.prisma.entreprise.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException("Entreprise introuvable");
    const data: Prisma.EntrepriseUpdateInput = {};
    if (typeof body.actif === "boolean") data.actif = body.actif;
    if (typeof body.servicesSuspended === "boolean") {
      data.servicesSuspended = body.servicesSuspended;
    }
    if (!Object.keys(data).length) {
      throw new BadRequestException("Aucun changement de statut");
    }
    await this.prisma.entreprise.update({ where: { id }, data });
    return this.getEntrepriseDetailAdmin(id);
  }

  private readonly entrepriseDemandeAdminInclude = {
    entreprise: { select: { id: true, nom: true } },
    site: {
      select: {
        id: true,
        nom: true,
        adresse: true,
        contact: true,
        telephone: true,
        acces: true,
      },
    },
    superviseur: { select: { id: true, displayName: true } },
    prestataire: { select: { id: true, nom: true } },
    prestataireInterne: { select: { id: true, displayName: true } },
  } as const;

  async listDemandesAdmin() {
    const rows = await this.prisma.entrepriseDemande.findMany({
      include: this.entrepriseDemandeAdminInclude,
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return {
      items: rows.map((d) => ({
        ...this.mapDemande(d),
        entrepriseId: d.entreprise.id,
        entrepriseNom: d.entreprise.nom,
      })),
    };
  }

  async getDemandeAdmin(demandeId: string) {
    const row = await this.prisma.entrepriseDemande.findUnique({
      where: { id: demandeId },
      include: this.entrepriseDemandeAdminInclude,
    });
    if (!row) throw new NotFoundException("Demande introuvable");
    return {
      ...this.mapDemande(row),
      entrepriseId: row.entreprise.id,
      entrepriseNom: row.entreprise.nom,
    };
  }

  async updateDemandeAdmin(
    demandeId: string,
    body: {
      statut?: StatutEntrepriseDemande;
      superviseurNom?: string | null;
      superviseurId?: string | null;
      prestataireNom?: string | null;
      prestataireId?: string | null;
      prestataireInterneId?: string | null;
    },
  ) {
    const existing = await this.prisma.entrepriseDemande.findUnique({
      where: { id: demandeId },
    });
    if (!existing) throw new NotFoundException("Demande introuvable");

    const data: {
      statut?: StatutEntrepriseDemande;
      superviseurNom?: string | null;
      superviseurId?: string | null;
      prestataireNom?: string | null;
      prestataireId?: string | null;
      prestataireInterneId?: string | null;
    } = {};

    if (body.statut !== undefined) data.statut = body.statut;
    if (body.superviseurId !== undefined) {
      const sid = body.superviseurId?.trim() || null;
      data.superviseurId = sid;
      if (sid) {
        const s = await this.prisma.superviseur.findUnique({
          where: { id: sid },
          select: { displayName: true },
        });
        if (!s) throw new NotFoundException("Superviseur introuvable");
        data.superviseurNom =
          body.superviseurNom?.trim() || s.displayName || null;
      } else if (body.superviseurNom !== undefined) {
        data.superviseurNom = body.superviseurNom?.trim() || null;
      } else {
        data.superviseurNom = null;
      }
    } else if (body.superviseurNom !== undefined) {
      const nom = body.superviseurNom?.trim() || null;
      data.superviseurNom = nom;
      if (nom) {
        const match = await this.prisma.superviseur.findFirst({
          where: { displayName: { equals: nom, mode: "insensitive" } },
          select: { id: true, displayName: true },
        });
        if (match) {
          data.superviseurId = match.id;
          data.superviseurNom = match.displayName;
        } else {
          data.superviseurId = null;
        }
      } else {
        data.superviseurId = null;
      }
    }
    if (body.prestataireInterneId !== undefined) {
      const iid = body.prestataireInterneId?.trim() || null;
      data.prestataireInterneId = iid;
      if (iid) {
        const pi = await this.prisma.prestataireInterne.findUnique({
          where: { id: iid },
          select: { displayName: true },
        });
        if (!pi) throw new NotFoundException("Prestataire interne introuvable");
        data.prestataireNom =
          body.prestataireNom?.trim() || pi.displayName || null;
        // Affectation B2B : salarié MS, pas le prestataire marketplace.
        data.prestataireId = null;
      } else if (body.prestataireNom !== undefined) {
        data.prestataireNom = body.prestataireNom?.trim() || null;
      } else {
        data.prestataireNom = null;
      }
    } else if (body.prestataireId !== undefined) {
      const id = body.prestataireId?.trim() || null;
      data.prestataireId = id;
      if (id) {
        const p = await this.prisma.prestataire.findUnique({
          where: { id },
          select: { nom: true },
        });
        if (!p) throw new NotFoundException("Prestataire introuvable");
        data.prestataireNom =
          body.prestataireNom?.trim() ||
          collapseDuplicateNameTokens(p.nom) ||
          null;
        data.prestataireInterneId = null;
      } else if (body.prestataireNom !== undefined) {
        data.prestataireNom = body.prestataireNom?.trim() || null;
      } else {
        data.prestataireNom = null;
      }
    } else if (body.prestataireNom !== undefined) {
      data.prestataireNom = body.prestataireNom?.trim() || null;
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException("Aucune modification");
    }

    const updated = await this.prisma.entrepriseDemande.update({
      where: { id: demandeId },
      data,
      include: this.entrepriseDemandeAdminInclude,
    });
    return {
      ...this.mapDemande(updated),
      entrepriseId: updated.entreprise.id,
      entrepriseNom: updated.entreprise.nom,
    };
  }

  /** @deprecated Prefer updateDemandeAdmin */
  async updateDemandeStatutAdmin(
    demandeId: string,
    statut: StatutEntrepriseDemande,
  ) {
    return this.updateDemandeAdmin(demandeId, { statut });
  }

  async listFactures(userId: string) {
    const e = await this.getEntrepriseForUser(userId);
    const [items, payments] = await Promise.all([
      this.billing.listFactures(e.id),
      this.billing.listPaiements(e.id),
    ]);
    return { items, payments };
  }

  /** Initie un encaissement SamirPay (Wave / OM / Free / CB) pour une facture. */
  async initFactureSamirPayCheckout(
    userId: string,
    dto: InitFactureSamirPayDto,
  ) {
    if (!this.samirpay.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement SamirPay non configuré sur le serveur",
      );
    }

    const entreprise = await this.prisma.entreprise.findFirst({
      where: { userId, actif: true },
      select: { id: true, nom: true },
    });
    if (!entreprise) {
      throw new NotFoundException("Espace entreprise introuvable");
    }

    await this.billing.syncEntrepriseBilling(entreprise.id);

    const facture = await this.billing.getFactureForEntreprise(
      entreprise.id,
      dto.factureId.trim(),
    );
    if (!facture) {
      throw new NotFoundException("Facture introuvable");
    }

    const reste = Math.max(
      0,
      Math.round(Number(facture.amountTtc) - Number(facture.amountPaid)),
    );
    if (reste <= 0) {
      throw new BadRequestException("Cette facture est déjà soldée");
    }

    const amountFcfa = Math.round(Number(dto.amountFcfa));
    if (!Number.isFinite(amountFcfa) || amountFcfa <= 0) {
      throw new BadRequestException("Montant invalide");
    }
    if (amountFcfa > reste) {
      throw new BadRequestException(
        `Montant trop élevé (reste à payer : ${reste} FCFA)`,
      );
    }

    const method = (dto.method || "Wave").trim() || "Wave";
    const orderId = `entfac_${facture.id}_${String(Date.now())}`;
    this.logger.log(
      `Paiement facture entreprise init SamirPay facture=${facture.reference} amount=${String(amountFcfa)} method=${method}`,
    );

    const inv = await this.samirpay.initPayment({
      amountFcfa,
      orderId,
    });
    await this.samirpay.saveIntent({
      orderId,
      transactionId: inv.transactionId,
      kind: "abonnement",
      amountFcfa,
      checkoutUrl: inv.checkoutUrl,
      meta: {
        kind: "facture_entreprise",
        entrepriseId: entreprise.id,
        entrepriseNom: entreprise.nom.slice(0, 80),
        factureId: facture.id,
        factureRef: facture.reference,
        label: (dto.label ?? "").trim() || facture.periodLabel,
        method,
      },
    });

    return {
      invoiceToken: inv.publicToken,
      orderId,
      checkoutUrl: inv.checkoutUrl ?? "",
      amountFcfa,
      factureId: facture.reference,
      method,
      message:
        inv.message ||
        "Ouvrez le lien SamirPay pour finaliser le paiement (Wave, Orange Money ou Free Money).",
    };
  }

  /** Vérifie le statut SamirPay d’une facture et enregistre le paiement si payé. */
  async getFactureSamirPayStatus(userId: string, token: string) {
    if (!this.samirpay.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement SamirPay non configuré sur le serveur",
      );
    }
    const tid = String(token || "").trim();
    if (!tid) throw new BadRequestException("token manquant");

    const entreprise = await this.prisma.entreprise.findFirst({
      where: { userId, actif: true },
      select: { id: true },
    });
    if (!entreprise) {
      throw new NotFoundException("Espace entreprise introuvable");
    }

    const intent = await this.samirpay.findIntent(tid);
    if (!intent) {
      throw new NotFoundException("Paiement SamirPay introuvable");
    }

    const meta =
      intent.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : {};
    if (String(meta.entrepriseId ?? "") !== entreprise.id) {
      throw new NotFoundException("Paiement SamirPay introuvable");
    }
    if (String(meta.kind ?? "") !== "facture_entreprise") {
      throw new BadRequestException("Ce paiement ne correspond pas à une facture");
    }

    const status = await this.samirpay.getPaymentStatus(
      intent.transactionId || intent.orderId,
    );
    const factureRef = String(meta.factureRef ?? meta.factureId ?? "");
    const method = String(meta.method ?? "SamirPay");
    const paid = status.state === "paid";

    if (paid && !meta.settledAt) {
      await this.billing.markFacturePaid(
        entreprise.id,
        factureRef,
        intent.amountFcfa,
        {
          method: `${method} (SamirPay)`,
          reference: intent.orderId,
        },
      );
      await this.prisma.samirPaymentIntent.update({
        where: { id: intent.id },
        data: {
          meta: {
            ...meta,
            settledAt: new Date().toISOString(),
            samirState: status.state,
          },
        },
      });
    } else {
      await this.prisma.samirPaymentIntent.update({
        where: { id: intent.id },
        data: {
          meta: {
            ...meta,
            samirState: status.state,
            lastCheckedAt: new Date().toISOString(),
          },
        },
      });
    }

    return {
      paid,
      state: status.state,
      factureId: factureRef,
      amountFcfa: intent.amountFcfa,
      orderId: intent.orderId,
      method: `${method} (SamirPay)`,
      checkoutUrl: intent.checkoutUrl || "",
      message: status.message || null,
    };
  }

  /** Initie un Checkout Stripe (carte ou virement SEPA) pour une facture entreprise. */
  async initFactureStripeCheckout(userId: string, dto: InitFactureStripeDto) {
    if (!this.stripe.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement Stripe non configuré sur le serveur",
      );
    }

    const entreprise = await this.prisma.entreprise.findFirst({
      where: { userId, actif: true },
      select: { id: true, nom: true, emailContact: true },
    });
    if (!entreprise) {
      throw new NotFoundException("Espace entreprise introuvable");
    }

    await this.billing.syncEntrepriseBilling(entreprise.id);

    const facture = await this.billing.getFactureForEntreprise(
      entreprise.id,
      dto.factureId.trim(),
    );
    if (!facture) {
      throw new NotFoundException("Facture introuvable");
    }

    const reste = Math.max(
      0,
      Math.round(Number(facture.amountTtc) - Number(facture.amountPaid)),
    );
    if (reste <= 0) {
      throw new BadRequestException("Cette facture est déjà soldée");
    }

    const amountFcfa = Math.round(Number(dto.amountFcfa));
    if (!Number.isFinite(amountFcfa) || amountFcfa <= 0) {
      throw new BadRequestException("Montant invalide");
    }
    if (amountFcfa > reste) {
      throw new BadRequestException(
        `Montant trop élevé (reste à payer : ${reste} FCFA)`,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });

    const factureRef = facture.reference;
    const label = (dto.label ?? "").trim() || facture.periodLabel;
    const description = `Facture ${factureRef} · ${label} · ${entreprise.nom}`;

    return this.stripe.createEntrepriseFactureCheckout({
      amountFcfa,
      factureId: factureRef,
      description,
      successUrl: dto.successUrl.trim(),
      cancelUrl: dto.cancelUrl.trim(),
      customerEmail:
        user?.email?.trim() || entreprise.emailContact?.trim() || null,
      method: dto.method === "card" ? "card" : "bank_transfer",
      metadata: {
        entrepriseId: entreprise.id,
        entrepriseNom: entreprise.nom.slice(0, 80),
        factureDbId: facture.id,
      },
    });
  }

  /** Vérifie le statut d'une session Checkout Stripe facture entreprise. */
  async getFactureStripeStatus(userId: string, sessionId: string) {
    if (!this.stripe.isConfigured()) {
      throw new ServiceUnavailableException(
        "Paiement Stripe non configuré sur le serveur",
      );
    }

    const sid = sessionId.trim();
    if (!sid) throw new BadRequestException("sessionId manquant");

    const entreprise = await this.prisma.entreprise.findFirst({
      where: { userId, actif: true },
      select: { id: true },
    });
    if (!entreprise) {
      throw new NotFoundException("Espace entreprise introuvable");
    }

    const intent = await this.stripe.findEntrepriseFactureIntent(sid);
    if (!intent) {
      throw new NotFoundException("Session Stripe introuvable");
    }

    const meta =
      intent.meta && typeof intent.meta === "object" && !Array.isArray(intent.meta)
        ? (intent.meta as Record<string, unknown>)
        : {};
    if (String(meta.entrepriseId ?? "") !== entreprise.id) {
      throw new NotFoundException("Session Stripe introuvable");
    }

    const session = await this.stripe.retrieveCheckoutSession(sid);
    const paid = session.payment_status === "paid";
    const factureId = String(meta.factureId ?? session.metadata?.factureId ?? "");
    const methodCode =
      String(meta.method ?? session.metadata?.method ?? "") === "card"
        ? "card"
        : "bank_transfer";
    const methodLabel =
      methodCode === "card"
        ? "Carte bancaire (Stripe)"
        : "Virement bancaire (Stripe)";

    if (paid && !meta.settledAt) {
      await this.billing.markFacturePaid(
        entreprise.id,
        factureId,
        intent.amountFcfa,
        {
          method: methodLabel,
          reference: intent.orderId,
        },
      );
    }

    await this.prisma.samirPaymentIntent.update({
      where: { id: intent.id },
      data: {
        meta: {
          ...meta,
          method: methodCode,
          paymentStatus: session.payment_status,
          status: session.status,
          paidAt: paid ? new Date().toISOString() : meta.paidAt,
          settledAt: paid
            ? (meta.settledAt ?? new Date().toISOString())
            : meta.settledAt,
        } as Prisma.InputJsonValue,
      },
    });

    return {
      sessionId: session.id,
      paid,
      status: session.status,
      paymentStatus: session.payment_status,
      method: methodCode,
      methodLabel,
      factureId,
      amountFcfa: intent.amountFcfa,
      currency: String(meta.currency ?? session.currency ?? "eur"),
      orderId: intent.orderId,
    };
  }
}
