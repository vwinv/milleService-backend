import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { createHmac, randomBytes } from "crypto";
import { Prisma } from "../../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { CloudinaryService } from "../cloudinary/cloudinary.service.js";
import { LegalSettingsService } from "./legal-settings.service.js";
import { ContratSalariePdfService } from "./contrat-salarie-pdf.service.js";
import type {
  ContratSalariePdfData,
  RhContratKind,
} from "./contrat-salarie.types.js";

type ContratFields = {
  salaireMensuel: Prisma.Decimal | null;
  dateNaissance: Date | null;
  lieuNaissance: string | null;
  adresse: string | null;
  pieceIdentite: string | null;
  typeContrat: string | null;
  dateFinCdd: Date | null;
  periodeEssai: string | null;
  horaires: string | null;
  indemnites: string | null;
  avantages: string | null;
  modePaiement: string | null;
  contratUrl: string | null;
  contratSigneUrl: string | null;
  contratSignatureToken: string | null;
  contratEnvoyeAt: Date | null;
  contratSigneAt: Date | null;
  signatureUrl: string | null;
  displayName: string;
  startedAt: Date;
  telephone: string | null;
};

export type RhContratPatchBody = {
  salaireMensuel?: number | string | null;
  dateNaissance?: string | null;
  lieuNaissance?: string | null;
  adresse?: string | null;
  pieceIdentite?: string | null;
  typeContrat?: string | null;
  dateFinCdd?: string | null;
  periodeEssai?: string | null;
  horaires?: string | null;
  indemnites?: string | null;
  avantages?: string | null;
  modePaiement?: string | null;
};

@Injectable()
export class RhContratsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryService,
    private readonly legal: LegalSettingsService,
    private readonly pdf: ContratSalariePdfService,
  ) {}

  private siteBase() {
    const configured = (
      process.env.PUBLIC_SITE_URL?.trim() ||
      process.env.NUXT_PUBLIC_SITE_URL?.trim() ||
      ""
    ).replace(/\/$/, "");
    // En local, forcer le backoffice local même si PUBLIC_SITE_URL pointe en prod.
    if (
      process.env.NODE_ENV !== "production" &&
      configured &&
      !/localhost|127\.0\.0\.1/.test(configured)
    ) {
      return "http://localhost:3000";
    }
    return configured || "http://localhost:3000";
  }

  private tokenSecret() {
    return (
      process.env.RH_CONTRAT_TOKEN_SECRET?.trim() ||
      process.env.JWT_SECRET?.trim() ||
      "mille-services-rh-contrat"
    );
  }

  private makeToken(kind: RhContratKind, id: string) {
    const nonce = randomBytes(16).toString("hex");
    const payload = `${kind}.${id}.${nonce}`;
    const sig = createHmac("sha256", this.tokenSecret())
      .update(payload)
      .digest("hex")
      .slice(0, 24);
    return `${payload}.${sig}`;
  }

  private formatDate(d: Date | null | undefined) {
    if (!d) return "";
    const x = new Date(d);
    if (Number.isNaN(x.getTime())) return "";
    return x.toLocaleDateString("fr-FR", {
      day: "2-digit",
      month: "long",
      year: "numeric",
    });
  }

  private formatMoney(n: number) {
    return Math.round(n)
      .toLocaleString("fr-FR")
      .replace(/\u202f/g, " ");
  }

  private parseOptionalDate(raw: string | null | undefined) {
    if (raw == null || String(raw).trim() === "") return null;
    const d = new Date(String(raw));
    if (Number.isNaN(d.getTime())) {
      throw new BadRequestException("Date invalide");
    }
    return d;
  }

  private parseSalaire(raw: number | string | null | undefined) {
    if (raw == null || raw === "") return null;
    const n =
      typeof raw === "number"
        ? raw
        : Number(String(raw).replace(/\s/g, "").replace(",", "."));
    if (!Number.isFinite(n) || n < 0) {
      throw new BadRequestException("Salaire mensuel invalide");
    }
    return new Prisma.Decimal(Math.round(n * 100) / 100);
  }

  buildContratPatch(body: RhContratPatchBody): Record<string, unknown> {
    const data: Record<string, unknown> = {};
    if (body.salaireMensuel !== undefined) {
      data.salaireMensuel = this.parseSalaire(body.salaireMensuel);
    }
    if (body.dateNaissance !== undefined) {
      data.dateNaissance = this.parseOptionalDate(body.dateNaissance);
    }
    if (body.lieuNaissance !== undefined) {
      data.lieuNaissance = String(body.lieuNaissance || "").trim() || null;
    }
    if (body.adresse !== undefined) {
      data.adresse = String(body.adresse || "").trim() || null;
    }
    if (body.pieceIdentite !== undefined) {
      data.pieceIdentite = String(body.pieceIdentite || "").trim() || null;
    }
    if (body.typeContrat !== undefined) {
      const t = String(body.typeContrat || "")
        .trim()
        .toUpperCase();
      if (t && t !== "CDI" && t !== "CDD") {
        throw new BadRequestException("Type de contrat invalide (CDI ou CDD)");
      }
      data.typeContrat = t || null;
    }
    if (body.dateFinCdd !== undefined) {
      data.dateFinCdd = this.parseOptionalDate(body.dateFinCdd);
    }
    if (body.periodeEssai !== undefined) {
      data.periodeEssai = String(body.periodeEssai || "").trim() || null;
    }
    if (body.horaires !== undefined) {
      data.horaires = String(body.horaires || "").trim() || null;
    }
    if (body.indemnites !== undefined) {
      data.indemnites = String(body.indemnites || "").trim() || null;
    }
    if (body.avantages !== undefined) {
      data.avantages = String(body.avantages || "").trim() || null;
    }
    if (body.modePaiement !== undefined) {
      data.modePaiement = String(body.modePaiement || "").trim() || null;
    }
    return data;
  }

  serializeContratFields(row: ContratFields) {
    const salaire =
      row.salaireMensuel != null ? Number(row.salaireMensuel) : null;
    return {
      salaireMensuel: salaire,
      dateNaissance: row.dateNaissance
        ? row.dateNaissance.toISOString().slice(0, 10)
        : null,
      lieuNaissance: row.lieuNaissance,
      adresse: row.adresse,
      pieceIdentite: row.pieceIdentite,
      typeContrat: row.typeContrat,
      dateFinCdd: row.dateFinCdd
        ? row.dateFinCdd.toISOString().slice(0, 10)
        : null,
      periodeEssai: row.periodeEssai,
      horaires: row.horaires,
      indemnites: row.indemnites,
      avantages: row.avantages,
      modePaiement: row.modePaiement,
      contratUrl: row.contratUrl,
      contratSigneUrl: row.contratSigneUrl,
      contratEnvoyeAt: row.contratEnvoyeAt?.toISOString() ?? null,
      contratSigneAt: row.contratSigneAt?.toISOString() ?? null,
      signatureUrl: row.signatureUrl,
      hasSalaire: salaire != null && salaire > 0,
      contratStatut: row.contratSigneAt
        ? "SIGNE"
        : row.contratEnvoyeAt
          ? "EN_ATTENTE_SIGNATURE"
          : row.contratUrl
            ? "GENERE"
            : "A_GENERER",
    };
  }

  private async loadSubject(kind: RhContratKind, id: string) {
    if (kind === "SUPERVISEUR") {
      const row = await this.prisma.superviseur.findUnique({ where: { id } });
      if (!row) throw new NotFoundException("Superviseur introuvable");
      return {
        kind,
        id: row.id,
        row: row as typeof row & ContratFields,
        lieuTravail: (row.zones || []).join(" · ") || "",
        email: row.email,
      };
    }
    const row = await this.prisma.prestataireInterne.findUnique({
      where: { id },
      include: { service: { select: { libelle: true } } },
    });
    if (!row) throw new NotFoundException("Prestataire introuvable");
    return {
      kind,
      id: row.id,
      row: row as typeof row & ContratFields,
      lieuTravail: row.quartier || row.service?.libelle || "",
      email: null as string | null,
    };
  }

  private async persist(
    kind: RhContratKind,
    id: string,
    data: Record<string, unknown>,
  ) {
    if (kind === "SUPERVISEUR") {
      return this.prisma.superviseur.update({
        where: { id },
        data: data as Prisma.SuperviseurUpdateInput,
      });
    }
    return this.prisma.prestataireInterne.update({
      where: { id },
      data: data as Prisma.PrestataireInterneUpdateInput,
    });
  }

  private async fetchImageBuffer(url: string): Promise<Buffer> {
    const res = await fetch(url);
    if (!res.ok) {
      throw new BadRequestException("Impossible de récupérer la signature");
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  }

  private async buildPdfData(
    kind: RhContratKind,
    id: string,
    opts?: { signatureImage?: Buffer | null; dateSignature?: Date },
  ): Promise<{ reference: string; data: ContratSalariePdfData }> {
    const subject = await this.loadSubject(kind, id);
    const salaire =
      subject.row.salaireMensuel != null
        ? Number(subject.row.salaireMensuel)
        : null;
    if (salaire == null || !(salaire > 0)) {
      throw new BadRequestException(
        "Renseignez le salaire mensuel avant de générer le contrat.",
      );
    }

    const legal = await this.legal.getSettings();
    const typeContrat =
      String(subject.row.typeContrat || "CDI").toUpperCase() === "CDD"
        ? "CDD"
        : "CDI";
    const reference = `CTR-${kind === "SUPERVISEUR" ? "SUP" : "PRE"}-${id.slice(-8).toUpperCase()}`;
    const data: ContratSalariePdfData = {
      reference,
      fonction: kind === "SUPERVISEUR" ? "SUPERVISEUR" : "PRESTATAIRE",
      msSiege: legal.siege,
      msRccm: legal.rccm,
      msNinea: legal.ninea,
      msRepresentant: legal.representant,
      msFonction: legal.fonction,
      salarieNom: subject.row.displayName,
      dateNaissance: this.formatDate(subject.row.dateNaissance),
      lieuNaissance: subject.row.lieuNaissance || "",
      adresse: subject.row.adresse || "",
      pieceIdentite: subject.row.pieceIdentite || "",
      typeContrat,
      datePriseFonction: this.formatDate(subject.row.startedAt),
      dateFinCdd: this.formatDate(subject.row.dateFinCdd),
      periodeEssai: subject.row.periodeEssai || "",
      lieuTravail: subject.lieuTravail,
      horaires: subject.row.horaires || "",
      salaireMensuel: this.formatMoney(salaire),
      indemnites: subject.row.indemnites || "",
      avantages: subject.row.avantages || "",
      modePaiement: subject.row.modePaiement || "",
      responsableHierarchique: legal.representant || "Direction Mille Services",
      lieuSignature: "Dakar",
      dateSignature: this.formatDate(opts?.dateSignature ?? new Date()),
      signatureImage: opts?.signatureImage ?? null,
    };
    return { reference, data };
  }

  async generer(kind: RhContratKind, id: string) {
    const { reference, data } = await this.buildPdfData(kind, id);
    const buffer = await this.pdf.buildPdfBuffer(data);

    const uploaded = await this.cloudinary.uploadDocument(
      buffer,
      `contrat-travail-${reference}.pdf`,
      "application/pdf",
    );

    const updated = await this.persist(kind, id, {
      contratUrl: uploaded.secureUrl,
      // Regenerating resets electronic signature state, keeps présentiel upload if any.
      signatureUrl: null,
      contratSigneAt: null,
      contratEnvoyeAt: null,
      contratSigneUrl: null,
    });

    return {
      ...this.serializeContratFields(updated as unknown as ContratFields),
      message: "Contrat généré.",
    };
  }

  /** Régénère le PDF avec la signature image apposée (pour contrats déjà signés). */
  async apposerSignature(kind: RhContratKind, id: string) {
    const subject = await this.loadSubject(kind, id);
    const signatureUrl = subject.row.signatureUrl;
    if (!signatureUrl) {
      throw new BadRequestException(
        "Aucune signature électronique à apposer. Le salarié doit d’abord signer, ou uploadez un contrat signé présentiel.",
      );
    }
    const signatureImage = await this.fetchImageBuffer(signatureUrl);
    const { reference, data } = await this.buildPdfData(kind, id, {
      signatureImage,
      dateSignature: subject.row.contratSigneAt ?? new Date(),
    });
    const buffer = await this.pdf.buildPdfBuffer(data);
    const uploaded = await this.cloudinary.uploadDocument(
      buffer,
      `contrat-travail-signe-${reference}.pdf`,
      "application/pdf",
    );
    const updated = await this.persist(kind, id, {
      contratSigneUrl: uploaded.secureUrl,
      contratSigneAt: subject.row.contratSigneAt ?? new Date(),
      signatureUrl,
    });
    return {
      ...this.serializeContratFields(updated as unknown as ContratFields),
      message: "Signature apposée sur le contrat PDF.",
    };
  }

  async creerLienSignature(kind: RhContratKind, id: string) {
    const subject = await this.loadSubject(kind, id);
    const salaire =
      subject.row.salaireMensuel != null
        ? Number(subject.row.salaireMensuel)
        : null;
    if (salaire == null || !(salaire > 0)) {
      throw new BadRequestException(
        "Le salaire mensuel doit être renseigné pour générer le lien de signature.",
      );
    }

    let contratUrl = subject.row.contratUrl;
    if (!contratUrl) {
      const generated = await this.generer(kind, id);
      contratUrl = generated.contratUrl;
    }

    const token = this.makeToken(kind, id);
    const updated = await this.persist(kind, id, {
      contratSignatureToken: token,
      contratEnvoyeAt: new Date(),
      contratUrl,
    });

    const signatureUrl = `${this.siteBase()}/contrat-salarie?token=${encodeURIComponent(token)}`;
    return {
      ...this.serializeContratFields(updated as unknown as ContratFields),
      signatureLink: signatureUrl,
      message: "Lien de signature généré.",
    };
  }

  async uploadSigne(
    kind: RhContratKind,
    id: string,
    body: { url?: string },
  ) {
    const url = String(body?.url || "").trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new BadRequestException("URL du contrat signé invalide");
    }
    await this.loadSubject(kind, id);
    const updated = await this.persist(kind, id, {
      contratSigneUrl: url,
      contratSigneAt: new Date(),
      // Présentiel : pas forcément de signature image séparée.
    });
    return {
      ...this.serializeContratFields(updated as unknown as ContratFields),
      message: "Contrat signé (présentiel) enregistré.",
    };
  }

  async getSuiviPublic(token: string) {
    const t = String(token || "").trim();
    if (!t) throw new BadRequestException("Jeton manquant");

    const sup = await this.prisma.superviseur.findFirst({
      where: { contratSignatureToken: t },
    });
    if (sup) {
      return this.formatSuivi("SUPERVISEUR", sup);
    }
    const pre = await this.prisma.prestataireInterne.findFirst({
      where: { contratSignatureToken: t },
    });
    if (pre) {
      return this.formatSuivi("PRESTATAIRE_INTERNE", pre);
    }
    throw new NotFoundException("Lien de signature invalide ou expiré");
  }

  private formatSuivi(kind: RhContratKind, row: ContratFields & { id: string }) {
    return {
      kind,
      id: row.id,
      displayName: row.displayName,
      telephone: row.telephone,
      salaireMensuel:
        row.salaireMensuel != null ? Number(row.salaireMensuel) : null,
      contratUrl: row.contratUrl,
      contratSigneUrl: row.contratSigneUrl,
      signatureUrl: row.signatureUrl,
      contratSigneAt: row.contratSigneAt?.toISOString() ?? null,
      dejaSigne: Boolean(row.contratSigneAt),
      fonctionLabel:
        kind === "SUPERVISEUR"
          ? "Superviseur Mille Services"
          : "Prestataire Mille Services",
    };
  }

  async signerPublic(body: { token?: string; signatureUrl?: string }) {
    const token = String(body?.token || "").trim();
    const signatureUrl = String(body?.signatureUrl || "").trim();
    if (!token) throw new BadRequestException("Jeton manquant");
    if (!/^https?:\/\//i.test(signatureUrl)) {
      throw new BadRequestException("Signature invalide");
    }

    const suivi = await this.getSuiviPublic(token);
    if (suivi.dejaSigne) {
      throw new BadRequestException("Ce contrat est déjà signé");
    }
    if (!suivi.contratUrl) {
      throw new BadRequestException("Contrat introuvable");
    }

    const signedAt = new Date();
    const signatureImage = await this.fetchImageBuffer(signatureUrl);
    const { reference, data } = await this.buildPdfData(suivi.kind, suivi.id, {
      signatureImage,
      dateSignature: signedAt,
    });
    const buffer = await this.pdf.buildPdfBuffer(data);
    const uploaded = await this.cloudinary.uploadDocument(
      buffer,
      `contrat-travail-signe-${reference}.pdf`,
      "application/pdf",
    );

    const updated = await this.persist(suivi.kind, suivi.id, {
      signatureUrl,
      contratSigneAt: signedAt,
      contratSigneUrl: uploaded.secureUrl,
    });

    return {
      ok: true,
      ...this.formatSuivi(
        suivi.kind,
        updated as unknown as ContratFields & { id: string },
      ),
      message: "Contrat signé. Merci.",
    };
  }
}
