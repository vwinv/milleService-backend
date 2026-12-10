import { Injectable, Logger } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;

  private getFrom(): string {
    return (
      process.env.SMTP_FROM?.trim() ||
      process.env.MAIL_FROM?.trim() ||
      "Mille Services <noreply@mille-services.com>"
    );
  }

  private getSiteUrl(): string {
    return (
      process.env.PUBLIC_SITE_URL?.trim() ||
      process.env.SITE_URL?.trim() ||
      "https://mille-services.com"
    );
  }

  private getTransporter(): Transporter | null {
    if (this.transporter) return this.transporter;

    const host = process.env.SMTP_HOST?.trim();
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();
    if (!host || !user || !pass) {
      this.logger.warn(
        "SMTP non configuré (SMTP_HOST / SMTP_USER / SMTP_PASS). Les e-mails ne seront pas envoyés.",
      );
      return null;
    }

    const port = Number(process.env.SMTP_PORT || 587);
    const secure =
      process.env.SMTP_SECURE === "true" ||
      process.env.SMTP_SECURE === "1" ||
      port === 465;

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
    });
    return this.transporter;
  }

  private wrapHtml(title: string, bodyHtml: string): string {
    const site = this.getSiteUrl().replace(/\/$/, "");
    return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
</head>
<body style="margin:0;padding:0;background:#F5F6FA;font-family:Poppins,Arial,Helvetica,sans-serif;color:#1F2433;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F6FA;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:20px;overflow:hidden;border:1px solid #E6E8F0;">
          <tr>
            <td style="background:#020B51;padding:28px 28px 24px;">
              <p style="margin:0;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#C9CFF0;font-weight:700;">Mille Services</p>
              <h1 style="margin:10px 0 0;font-size:24px;line-height:1.25;color:#ffffff;font-weight:800;">${title}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:0 28px 28px;">
              <div style="border-radius:14px;background:#F3F5FF;padding:14px 16px;font-size:13px;line-height:1.55;color:#4A5072;">
                Besoin d’aide ? Appelez-nous au
                <a href="tel:+221766444400" style="color:#2F6BFF;font-weight:700;text-decoration:none;">+221 76 644 44 00</a>
                · 24h/7
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:0 28px 24px;font-size:12px;color:#8B8EA3;line-height:1.5;">
              Cet e-mail a été envoyé automatiquement par
              <a href="${site}" style="color:#2F6BFF;text-decoration:none;">Mille Services</a>.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
  }

  async sendMail(options: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  }): Promise<boolean> {
    const transporter = this.getTransporter();
    if (!transporter) return false;
    try {
      await transporter.sendMail({
        from: this.getFrom(),
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      });
      this.logger.log(`E-mail envoyé à ${options.to} — ${options.subject}`);
      return true;
    } catch (e) {
      this.logger.error(
        `Échec envoi e-mail à ${options.to}: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return false;
    }
  }

  private getAdminNotifyEmail(): string | null {
    const raw =
      process.env.ADMIN_NOTIFY_EMAIL?.trim() ||
      process.env.SMTP_USER?.trim() ||
      "";
    return raw || null;
  }

  async sendSouscriptionRecue(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    offreName: string;
    reference: string;
    suiviPassword?: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const subject = `Dossier reçu — Offre ${params.offreName} (${params.reference})`;
    const passwordBlock = params.suiviPassword
      ? `
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #DDE3FF;background:#F8F9FC;padding:14px 16px;">
        <p style="margin:0;font-size:12px;color:#8B8EA3;font-weight:700;text-transform:uppercase;letter-spacing:.06em;">Mot de passe de suivi</p>
        <p style="margin:6px 0 0;font-size:18px;font-weight:800;color:#020B51;font-family:ui-monospace,Menlo,Consolas,monospace;">${this.escape(params.suiviPassword)}</p>
        <p style="margin:10px 0 0;font-size:13px;color:#4A5072;line-height:1.5;">Conservez-le : il permet de suivre votre dossier sur <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">${this.escape(suiviUrl)}</a>.</p>
      </div>`
      : "";
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Nous avons bien reçu le dossier de souscription de
        <strong>${this.escape(params.entrepriseNom)}</strong>
        pour l’offre <strong>${this.escape(params.offreName)}</strong>
        (bon de commande, NINEA, RCCM et pièce d’identité).
      </p>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.6;">
        Votre dossier est passé en <strong>étude</strong>. Notre équipe examine
        vos documents sous <strong>48 h ouvrées</strong>. Vous pourrez suivre
        l’avancement, remplacer un document rejeté et signer le contrat depuis
        l’espace de suivi.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #DDE3FF;background:#F8F9FC;padding:14px 16px;">
        <p style="margin:0;font-size:12px;color:#8B8EA3;font-weight:700;text-transform:uppercase;letter-spacing:.06em;">Numéro de dossier</p>
        <p style="margin:6px 0 0;font-size:20px;font-weight:800;color:#020B51;letter-spacing:.04em;">${this.escape(params.reference)}</p>
      </div>
      ${passwordBlock}
      <p style="margin:0;font-size:15px;line-height:1.6;color:#4A5072;">
        Merci de votre confiance.<br/>L’équipe Mille Services
      </p>
    `;
    const text = [
      `Bonjour ${prenom},`,
      "",
      `Nous avons bien reçu le dossier de souscription de ${params.entrepriseNom} pour l'offre ${params.offreName}.`,
      "Notre équipe étudie votre dossier sous 48 h ouvrées.",
      "",
      `Numéro de dossier : ${params.reference}`,
      params.suiviPassword
        ? `Mot de passe de suivi : ${params.suiviPassword}`
        : "",
      `Suivi : ${suiviUrl}`,
      "",
      "L'équipe Mille Services",
    ]
      .filter(Boolean)
      .join("\n");

    return this.sendMail({
      to: params.to,
      subject,
      html: this.wrapHtml("Votre dossier est bien reçu", body),
      text,
    });
  }

  async sendSouscriptionDocumentRejete(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
    documentLabel: string;
    motif: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Pour le dossier <strong>${this.escape(params.reference)}</strong>
        (${this.escape(params.entrepriseNom)}), le document
        <strong>${this.escape(params.documentLabel)}</strong> a été rejeté.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #F5D0A9;background:#FFF8F0;padding:14px 16px;">
        <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:#8B8EA3;text-transform:uppercase;letter-spacing:.04em;">Motif</p>
        <p style="margin:0;font-size:14px;line-height:1.55;color:#7A4A10;">${this.escape(params.motif)}</p>
      </div>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Remplacez ce document depuis l’espace de suivi :
        <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">${this.escape(suiviUrl)}</a>
      </p>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Document rejeté — ${params.documentLabel} (${params.reference})`,
      html: this.wrapHtml("Document à remplacer", body),
      text: [
        `Bonjour ${prenom},`,
        "",
        `Document rejeté : ${params.documentLabel} (${params.reference}).`,
        `Motif : ${params.motif}`,
        `Suivi : ${suiviUrl}`,
      ].join("\n"),
    });
  }

  async sendSouscriptionDocsDemandes(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
    motif: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Pour le dossier <strong>${this.escape(params.reference)}</strong>
        (${this.escape(params.entrepriseNom)}), merci de mettre à jour certains documents.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #F5D0A9;background:#FFF8F0;padding:14px 16px;">
        <p style="margin:0;font-size:14px;line-height:1.55;color:#7A4A10;">${this.escape(params.motif)}</p>
      </div>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Connectez-vous à l’espace de suivi avec votre numéro de dossier et votre mot de passe :
        <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">${this.escape(suiviUrl)}</a>
      </p>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Documents à corriger — ${params.reference}`,
      html: this.wrapHtml("Documents à mettre à jour", body),
      text: `Bonjour ${prenom},\n\nDocuments à corriger pour ${params.reference} :\n${params.motif}\n\nSuivi : ${suiviUrl}\n`,
    });
  }

  async sendSouscriptionRefusee(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
    motif: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Le dossier <strong>${this.escape(params.reference)}</strong>
        de <strong>${this.escape(params.entrepriseNom)}</strong> a été refusé.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #F5C2C2;background:#FFF5F5;padding:14px 16px;">
        <p style="margin:0;font-size:14px;line-height:1.55;color:#9B1C1C;">${this.escape(params.motif)}</p>
      </div>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Dossier refusé — ${params.reference}`,
      html: this.wrapHtml("Dossier refusé", body),
      text: `Bonjour ${prenom},\n\nDossier ${params.reference} refusé.\nMotif : ${params.motif}\n`,
    });
  }

  async sendSouscriptionAcceptee(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Bonne nouvelle : le dossier <strong>${this.escape(params.reference)}</strong>
        de <strong>${this.escape(params.entrepriseNom)}</strong> est accepté.
        Le contrat est en préparation et vous sera bientôt proposé à la signature
        dans l’espace de suivi.
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;">
        <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">Ouvrir le suivi</a>
      </p>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Dossier accepté — ${params.reference}`,
      html: this.wrapHtml("Dossier accepté", body),
      text: `Bonjour ${prenom},\n\nDossier ${params.reference} accepté. Suivi : ${suiviUrl}\n`,
    });
  }

  /** Offre sur devis : le devis est disponible dans l’espace de suivi. */
  async sendSouscriptionDevis(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
    montantLabel: string;
    valideJusquau?: string | null;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const validite = params.valideJusquau
      ? `<li>Valable jusqu’au : <strong>${this.escape(params.valideJusquau)}</strong></li>`
      : "";
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Votre devis pour le dossier <strong>${this.escape(params.reference)}</strong>
        (<strong>${this.escape(params.entrepriseNom)}</strong>) est disponible.
      </p>
      <ul style="margin:0 0 14px;padding-left:18px;font-size:14px;line-height:1.6;color:#4A5072;">
        <li>Montant : <strong>${this.escape(params.montantLabel)}</strong></li>
        ${validite}
      </ul>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Consultez-le depuis l’espace de suivi : vous pouvez l’accepter, le refuser
        ou demander une modification.
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;">
        <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">Ouvrir le suivi</a>
      </p>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Votre devis — ${params.reference}`,
      html: this.wrapHtml("Votre devis", body),
      text: `Bonjour ${prenom},\n\nVotre devis (${params.montantLabel}) pour le dossier ${params.reference} est disponible. Suivi : ${suiviUrl}\n`,
    });
  }

  /** Notif admin : réponse du client à un devis. */
  async sendAdminDevisReponse(params: {
    reference: string;
    entrepriseNom: string;
    action: "accepte" | "refuse" | "modification";
    message?: string | null;
  }): Promise<boolean> {
    const to = this.getAdminNotifyEmail();
    if (!to) {
      this.logger.warn(
        "ADMIN_NOTIFY_EMAIL / SMTP_USER manquant : notif devis non envoyée.",
      );
      return false;
    }
    const site = this.getSiteUrl().replace(/\/$/, "");
    const label =
      params.action === "accepte"
        ? "a accepté le devis"
        : params.action === "refuse"
          ? "a refusé le devis"
          : "demande une modification du devis";
    const msg = params.message?.trim()
      ? `<p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#4A5072;">Message : ${this.escape(params.message.trim())}</p>`
      : "";
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        <strong>${this.escape(params.entrepriseNom)}</strong> (dossier
        <strong>${this.escape(params.reference)}</strong>) ${label}.
      </p>
      ${msg}
      <p style="margin:12px 0 0;font-size:13px;color:#8B8EA3;">${this.escape(site)}/admin/souscriptions-entreprises</p>
    `;
    return this.sendMail({
      to,
      subject: `[Admin] Devis — ${params.reference}`,
      html: this.wrapHtml("Réponse au devis", body),
      text: `${params.entrepriseNom} (${params.reference}) ${label}. ${params.message ?? ""}`,
    });
  }

  async sendSouscriptionContratEnvoye(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    reference: string;
  }): Promise<boolean> {
    const prenom = params.representant.trim() || "bonjour";
    const site = this.getSiteUrl().replace(/\/$/, "");
    const suiviUrl = `${site}/suivi-souscription`;
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Le contrat pour le dossier <strong>${this.escape(params.reference)}</strong>
        (${this.escape(params.entrepriseNom)}) est disponible.
        Connectez-vous à l’espace de suivi pour le signer électroniquement.
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;">
        <a href="${this.escape(suiviUrl)}" style="color:#2F6BFF;font-weight:700;">Signer le contrat</a>
      </p>
    `;
    return this.sendMail({
      to: params.to,
      subject: `Contrat à signer — ${params.reference}`,
      html: this.wrapHtml("Contrat à signer", body),
      text: `Bonjour ${prenom},\n\nContrat disponible pour ${params.reference}. Signature : ${suiviUrl}\n`,
    });
  }

  async sendAdminContratSigne(params: {
    reference: string;
    entrepriseNom: string;
    representant: string;
    signatureNom: string;
    email: string;
  }): Promise<boolean> {
    const to = this.getAdminNotifyEmail();
    if (!to) {
      this.logger.warn(
        "ADMIN_NOTIFY_EMAIL / SMTP_USER manquant : notif signature non envoyée.",
      );
      return false;
    }
    const site = this.getSiteUrl().replace(/\/$/, "");
    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Le contrat du dossier <strong>${this.escape(params.reference)}</strong>
        a été signé électroniquement.
      </p>
      <ul style="margin:0 0 14px;padding-left:18px;font-size:14px;line-height:1.6;color:#4A5072;">
        <li>Entreprise : ${this.escape(params.entrepriseNom)}</li>
        <li>Représentant : ${this.escape(params.representant)}</li>
        <li>Signataire : ${this.escape(params.signatureNom)}</li>
        <li>E-mail : ${this.escape(params.email)}</li>
      </ul>
      <p style="margin:0;font-size:14px;">
        Vous pouvez maintenant activer l’espace entreprise dans le back-office.
      </p>
      <p style="margin:12px 0 0;font-size:13px;color:#8B8EA3;">${this.escape(site)}/admin/souscriptions-entreprises</p>
    `;
    return this.sendMail({
      to,
      subject: `[Admin] Contrat signé — ${params.reference}`,
      html: this.wrapHtml("Contrat signé", body),
      text: `Contrat signé — ${params.reference} / ${params.entrepriseNom} / ${params.signatureNom}`,
    });
  }

  async sendCompteEntrepriseOuvert(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    offreName: string;
    temporaryPassword?: string | null;
    espaceSlug?: string | null;
  }): Promise<boolean> {
    const site = this.getSiteUrl().replace(/\/$/, "");
    const slug = String(params.espaceSlug || "").trim();
    const espacePath = slug
      ? `/espace-entreprise/${slug}`
      : "/espace-entreprise";
    const loginPath = slug
      ? `/espace-entreprise/${slug}/login`
      : "/espace-entreprise/login";
    const espaceUrl = `${site}${espacePath}`;
    const loginUrl = `${site}${loginPath}`;
    const prenom = params.representant.trim() || "bonjour";
    const subject = `Votre espace entreprise Mille Services est ouvert`;

    const accessBlock = params.temporaryPassword
      ? `
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #DDE3FF;background:#F8F9FC;padding:16px;">
        <p style="margin:0 0 10px;font-size:13px;font-weight:700;color:#020B51;">Vos accès</p>
        <p style="margin:0 0 6px;font-size:14px;line-height:1.55;"><strong>E-mail :</strong> ${this.escape(params.to)}</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.55;"><strong>Mot de passe temporaire :</strong> <span style="font-family:ui-monospace,Menlo,Consolas,monospace;background:#EEF1FF;padding:2px 8px;border-radius:8px;">${this.escape(params.temporaryPassword)}</span></p>
        <p style="margin:0;font-size:12px;color:#8B8EA3;line-height:1.5;">Pour votre sécurité, changez ce mot de passe dès votre première connexion.</p>
      </div>`
      : `
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #DDE3FF;background:#F8F9FC;padding:16px;">
        <p style="margin:0;font-size:14px;line-height:1.55;">
          Votre compte est activé. Connectez-vous avec l’e-mail
          <strong>${this.escape(params.to)}</strong>
          et le mot de passe déjà associé à cet espace.
        </p>
      </div>`;

    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Bonne nouvelle : la demande de <strong>${this.escape(params.entrepriseNom)}</strong>
        pour l’offre <strong>${this.escape(params.offreName)}</strong> a été validée par notre équipe.
      </p>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.6;">
        Votre espace entreprise est désormais ouvert. Vous pouvez y gérer vos sites et vos prestations Mille Services.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #FFE8A3;background:#FFF8E1;padding:16px;">
        <p style="margin:0 0 8px;font-size:13px;font-weight:700;color:#020B51;">Lien de votre espace</p>
        <p style="margin:0 0 6px;font-size:14px;line-height:1.55;">
          <a href="${espaceUrl}" style="color:#2149C4;word-break:break-all;font-weight:600;">${this.escape(espaceUrl)}</a>
        </p>
        <p style="margin:0;font-size:13px;line-height:1.55;color:#5B6180;">
          Connexion :
          <a href="${loginUrl}" style="color:#2149C4;word-break:break-all;">${this.escape(loginUrl)}</a>
        </p>
      </div>
      ${accessBlock}
      <p style="margin:0 0 10px;">
        <a href="${loginUrl}" style="display:inline-block;background:#020B51;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:999px;">
          Accéder à mon espace
        </a>
      </p>
      <p style="margin:0 0 22px;font-size:12px;line-height:1.5;color:#8B8EA3;">
        Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :<br/>
        <a href="${espaceUrl}" style="color:#2149C4;word-break:break-all;">${this.escape(espaceUrl)}</a>
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#4A5072;">
        Bienvenue chez Mille Services.<br/>L’équipe Mille Services
      </p>
    `;

    const textLines = [
      `Bonjour ${prenom},`,
      "",
      `La demande de ${params.entrepriseNom} pour l'offre ${params.offreName} a été validée.`,
      "Votre espace entreprise est ouvert.",
      "",
      `Lien de votre espace : ${espaceUrl}`,
      `Connexion : ${loginUrl}`,
      `E-mail : ${params.to}`,
    ];
    if (params.temporaryPassword) {
      textLines.push(`Mot de passe temporaire : ${params.temporaryPassword}`);
      textLines.push(
        "Changez ce mot de passe dès votre première connexion.",
      );
    }
    textLines.push("", "L'équipe Mille Services");

    return this.sendMail({
      to: params.to,
      subject,
      html: this.wrapHtml("Espace entreprise ouvert", body),
      text: textLines.join("\n"),
    });
  }

  /** Alerte J-10 : fin d’abonnement mensuel approche. */
  async sendAbonnementFinProche(params: {
    to: string;
    representant: string;
    entrepriseNom: string;
    offreName: string;
    dateFinLabel: string;
    daysLeft: number;
    factureReference?: string | null;
    amountTtc?: number | null;
    espaceSlug?: string | null;
  }): Promise<boolean> {
    const site = this.getSiteUrl().replace(/\/$/, "");
    const factuPath = params.espaceSlug
      ? `/espace-entreprise/${params.espaceSlug}/facturation`
      : "/espace-entreprise/login";
    const factuUrl = `${site}${factuPath}`;
    const prenom = params.representant.trim() || "bonjour";
    const subject = `Votre abonnement Mille Services se termine dans ${params.daysLeft} jour${params.daysLeft > 1 ? "s" : ""}`;

    const montantBlock =
      params.factureReference && params.amountTtc != null
        ? `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
            Facture <strong>${this.escape(params.factureReference)}</strong>
            · ${Math.round(params.amountTtc).toLocaleString("fr-FR")} FCFA TTC à régler avant le
            <strong>${this.escape(params.dateFinLabel)}</strong>.
          </p>`
        : `<p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
            Échéance de renouvellement : <strong>${this.escape(params.dateFinLabel)}</strong>.
          </p>`;

    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        L’abonnement <strong>${this.escape(params.offreName)}</strong> de
        <strong>${this.escape(params.entrepriseNom)}</strong> arrive à échéance dans
        <strong>${params.daysLeft} jour${params.daysLeft > 1 ? "s" : ""}</strong>.
      </p>
      ${montantBlock}
      <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#B42318;font-weight:700;">
        Sans paiement à l’échéance, vos services (nouvelles demandes) seront suspendus.
      </p>
      <p style="margin:0 0 22px;">
        <a href="${factuUrl}" style="display:inline-block;background:#020B51;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:999px;">
          Payer ma facture
        </a>
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#4A5072;">
        L’équipe Mille Services
      </p>
    `;

    const text = [
      `Bonjour ${prenom},`,
      "",
      `L'abonnement ${params.offreName} de ${params.entrepriseNom} se termine dans ${params.daysLeft} jour(s) (${params.dateFinLabel}).`,
      params.factureReference
        ? `Facture ${params.factureReference}${params.amountTtc != null ? ` · ${Math.round(params.amountTtc)} FCFA TTC` : ""}.`
        : "",
      "Sans paiement à l'échéance, vos services seront suspendus.",
      "",
      `Payer : ${factuUrl}`,
      "",
      "L'équipe Mille Services",
    ]
      .filter(Boolean)
      .join("\n");

    return this.sendMail({
      to: params.to,
      subject,
      html: this.wrapHtml("Fin d’abonnement proche", body),
      text,
    });
  }

  async sendCompteSuperviseurOuvert(params: {
    to: string;
    displayName: string;
    temporaryPassword: string;
  }): Promise<boolean> {
    const site = this.getSiteUrl().replace(/\/$/, "");
    const loginUrl = `${site}/espace-superviseur/login`;
    const prenom = params.displayName.trim() || "bonjour";
    const subject = `Vos accès superviseur Mille Services`;

    const body = `
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">Bonjour <strong>${this.escape(prenom)}</strong>,</p>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
        Votre compte <strong>superviseur terrain</strong> Mille Services a été créé.
      </p>
      <div style="margin:0 0 18px;border-radius:14px;border:1px solid #DDE3FF;background:#F8F9FC;padding:16px;">
        <p style="margin:0 0 10px;font-size:13px;font-weight:700;color:#020B51;">Vos accès</p>
        <p style="margin:0 0 6px;font-size:14px;line-height:1.55;"><strong>E-mail :</strong> ${this.escape(params.to)}</p>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.55;"><strong>Mot de passe temporaire :</strong> <span style="font-family:ui-monospace,Menlo,Consolas,monospace;background:#EEF1FF;padding:2px 8px;border-radius:8px;">${this.escape(params.temporaryPassword)}</span></p>
        <p style="margin:0;font-size:12px;color:#8B8EA3;line-height:1.5;">Pour votre sécurité, changez ce mot de passe dès votre première connexion.</p>
      </div>
      <p style="margin:0 0 22px;">
        <a href="${loginUrl}" style="display:inline-block;background:#020B51;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:999px;">
          Accéder à mon espace
        </a>
      </p>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#4A5072;">
        Bienvenue dans l’équipe terrain.<br/>L’équipe Mille Services
      </p>
    `;

    const text = [
      `Bonjour ${prenom},`,
      "",
      "Votre compte superviseur terrain Mille Services a été créé.",
      "",
      `Connexion : ${loginUrl}`,
      `E-mail : ${params.to}`,
      `Mot de passe temporaire : ${params.temporaryPassword}`,
      "Changez ce mot de passe dès votre première connexion.",
      "",
      "L'équipe Mille Services",
    ].join("\n");

    return this.sendMail({
      to: params.to,
      subject,
      html: this.wrapHtml("Compte superviseur ouvert", body),
      text,
    });
  }

  private escape(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
}
