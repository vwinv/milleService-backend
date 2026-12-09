import { Injectable } from "@nestjs/common";
import PDFKit from "pdfkit";
import type { ContratSouscriptionData } from "./contrat-souscription.types.js";

// CJS interop (nodenext)
const PDFDocument =
  (PDFKit as unknown as { default?: typeof PDFKit }).default ?? PDFKit;

@Injectable()
export class ContratSouscriptionPdfService {
  async buildPdfBuffer(data: ContratSouscriptionData): Promise<Buffer> {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 48, bottom: 48, left: 48, right: 48 },
      info: {
        Title: `Contrat de souscription — ${data.clientNom}`,
        Author: "Mille Services",
        Subject: data.referenceDossier,
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));

    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
    });

    const v = (value: string, fallback = "—") => {
      const t = String(value || "").trim();
      return t || fallback;
    };

    const title = (text: string) => {
      doc.moveDown(0.4);
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#020B51").text(text);
      doc.moveDown(0.25);
      doc.font("Helvetica").fontSize(9.5).fillColor("#1a1a1a");
    };

    const p = (text: string) => {
      doc.font("Helvetica").fontSize(9.5).fillColor("#1a1a1a").text(text, {
        align: "justify",
        lineGap: 1.5,
      });
      doc.moveDown(0.35);
    };

    const line = (label: string, value: string) => {
      doc
        .font("Helvetica-Bold")
        .fontSize(9.5)
        .fillColor("#1a1a1a")
        .text(`${label} `, { continued: true });
      doc.font("Helvetica").text(v(value));
      doc.moveDown(0.15);
    };

    doc
      .font("Helvetica-Bold")
      .fontSize(14)
      .fillColor("#020B51")
      .text("CONTRAT DE SOUSCRIPTION", { align: "center" });
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .text("AUX SERVICES MILLE SERVICES — ENTREPRISE CLIENTE", {
        align: "center",
      });
    doc.moveDown(0.3);
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#5B6180")
      .text(`Dossier ${v(data.referenceDossier)}`, { align: "center" });
    doc.moveDown(0.8);

    title("ENTRE LES SOUSSIGNÉS");
    p(
      `MILLE SERVICES, société de droit sénégalais, dont le siège social est situé à ${v(data.msSiege)}, immatriculée au RCCM sous le numéro ${v(data.msRccm)} et identifiée sous le NINEA ${v(data.msNinea)}, représentée par ${v(data.msRepresentant)}, agissant en qualité de ${v(data.msFonction)}, ci-après désignée « Mille Services » ;`,
    );
    p(
      `ET\nLa société ${v(data.clientNom)}, de forme juridique ${v(data.clientFormeJuridique)}, dont le siège social est situé à ${v(data.clientSiege)}, immatriculée au RCCM sous le numéro ${v(data.clientRccm)} et identifiée sous le NINEA ${v(data.clientNinea)}, représentée par ${v(data.clientRepresentant)}, agissant en qualité de ${v(data.clientFonction)}, ci-après désignée « le Client ».`,
    );
    p("Les parties conviennent de ce qui suit :");

    title("ARTICLE 1 — OBJET DU CONTRAT");
    p(
      "Le présent contrat définit les conditions dans lesquelles le Client souscrit aux services proposés par Mille Services au moyen de sa plateforme de gestion et de suivi des demandes de prestations. Selon les choix du Client et les services retenus, la plateforme peut notamment permettre de soumettre des demandes, suivre leur statut, consulter les rapports de prestation et états des lieux, accéder à un espace entreprise et à des indicateurs d’activité, ainsi que consulter les informations de facturation et de paiement.",
    );

    title("ARTICLE 2 — OFFRE ET SERVICES CHOISIS PAR LE CLIENT");
    p(
      "L’offre Mille Services est adaptée aux besoins et aux choix du Client. Les services, options, volumes, sites, utilisateurs et éventuelles prestations complémentaires retenus sont décrits et validés dans la fiche de souscription ci-dessous, qui fait partie intégrante du présent contrat.",
    );

    title("FICHE DE SOUSCRIPTION");
    line("Nom de l’entreprise :", data.clientNom);
    line(
      "Personne de contact / fonction :",
      `${v(data.clientRepresentant)} / ${v(data.clientFonction)}`,
    );
    line("Téléphone :", data.contactTelephone);
    line("Adresse e-mail :", data.contactEmail);
    line("Offre / formule choisie :", data.offreName);
    line("Services et fonctionnalités retenus :", data.servicesRetenus);
    line("Nombre de sites / établissements :", data.nbSites);
    line("Nombre de comptes utilisateurs :", data.nbComptes);
    line("Prestations ou options complémentaires :", data.optionsComplementaires);
    line("Date de démarrage souhaitée :", data.dateDemarrage);
    line("Durée de souscription :", data.dureeSouscription);
    line("Montant de l’abonnement :", `${v(data.montantAbonnement)} FCFA TTC`);
    line("Périodicité de facturation :", data.periodiciteFacturation);
    line("Conditions de paiement :", data.delaiPaiement);
    line("Mode de paiement :", data.modePaiement);

    doc.addPage();
    title("ARTICLE 3 — DURÉE ET PRISE D’EFFET");
    p(
      `Le présent contrat prend effet le ${v(data.datePriseEffet)}. Il est conclu pour une durée de ${v(data.dureeContrat)}.`,
    );
    p(
      `Les modalités de renouvellement, de modification ou de non-renouvellement sont les suivantes : ${v(data.modalitesRenouvellement)}.`,
    );
    p(
      "Toute modification de l’offre souscrite devra être acceptée par les parties par écrit.",
    );

    title("ARTICLE 4 — CONDITIONS FINANCIÈRES ET PAIEMENT");
    p(
      "Le Client s’engage à régler les montants indiqués dans la fiche de souscription et les éventuelles prestations complémentaires préalablement acceptées.",
    );
    p(`Mode de paiement retenu : ${v(data.modePaiement)}.`);
    p(
      "Les factures sont émises selon la périodicité et les échéances convenues. En cas de retard de paiement, Mille Services pourra adresser un rappel puis une mise en demeure. À défaut de régularisation dans le délai indiqué, la suspension des services pourra être envisagée dans le respect du contrat et de la réglementation applicable.",
    );

    title("ARTICLE 5 — OBLIGATIONS DE MILLE SERVICES");
    p(
      "• Mettre à disposition les fonctionnalités et services retenus dans la fiche de souscription.\n• Assurer la maintenance et le fonctionnement de la plateforme dans des conditions raisonnables.\n• Assurer le suivi administratif des demandes et, lorsque cela est prévu, l’affectation et le suivi des prestataires.\n• Mettre à disposition les rapports, états des lieux et documents prévus dans le service souscrit.\n• Traiter les demandes d’assistance selon les modalités communiquées au Client.\n• Préserver la confidentialité des informations du Client et mettre en œuvre des mesures raisonnables de sécurité.",
    );

    title("ARTICLE 6 — OBLIGATIONS DU CLIENT");
    p(
      "• Fournir des informations exactes et à jour concernant son entreprise, ses sites et ses utilisateurs.\n• Désigner les personnes autorisées à accéder à la plateforme et protéger leurs identifiants.\n• Décrire précisément les demandes et fournir les informations nécessaires à leur traitement.\n• Faciliter, lorsque nécessaire, l’accès aux sites concernés et la réalisation des prestations.\n• Consulter les rapports et signaler les réserves ou anomalies dans un délai raisonnable.\n• Régler les sommes dues aux échéances convenues.\n• Ne pas utiliser la plateforme à des fins frauduleuses ou contraires à la réglementation.",
    );

    title("ARTICLE 7 — DEMANDES ET SUIVI DES PRESTATIONS");
    p(
      "Chaque demande doit comporter les informations nécessaires à son traitement : nature de la prestation, localisation, description du besoin, date souhaitée et toute précision utile. Selon le processus opérationnel, une demande peut notamment passer par les statuts suivants : nouvelle, en cours de traitement, affectée à un prestataire, en cours de réalisation, terminée, annulée ou rejetée. L’affectation d’un prestataire et le démarrage d’une intervention dépendent de la disponibilité des ressources et des conditions de la prestation.",
    );

    title("ARTICLE 8 — RÉCLAMATIONS ET VALIDATION");
    p(
      `Le Client peut formuler une réclamation en décrivant les faits et en joignant, si possible, les justificatifs utiles. Les modalités de validation, de signalement des réserves et de traitement des réclamations sont les suivantes : ${v(data.modalitesReclamations)}.`,
    );

    title("ARTICLE 9 — CONFIDENTIALITÉ ET DONNÉES PERSONNELLES");
    p(
      "Les parties s’engagent à préserver la confidentialité des informations commerciales, financières, techniques et opérationnelles auxquelles elles ont accès dans le cadre du contrat. Les données personnelles sont traitées pour les besoins de la gestion des comptes, du traitement des demandes, de l’exécution des prestations, de la facturation et du suivi de la relation commerciale.",
    );

    doc.addPage();
    title("ARTICLE 10 — PROPRIÉTÉ INTELLECTUELLE");
    p(
      "La plateforme Mille Services, ses logiciels, marques, interfaces, éléments graphiques et contenus restent la propriété de leurs titulaires respectifs. Le présent contrat confère au Client un droit d’accès et d’utilisation limité, non exclusif et non transférable pendant la durée de souscription.",
    );

    title("ARTICLE 11 — SUSPENSION ET RÉSILIATION");
    p(
      `En cas de manquement contractuel, la partie concernée pourra adresser à l’autre une mise en demeure de régulariser la situation dans un délai de ${v(data.delaiMiseEnDemeure)} jours, sauf urgence ou disposition légale contraire. À défaut de régularisation, le contrat pourra être résilié dans les conditions prévues par la réglementation applicable.`,
    );
    p(
      `Le Client peut demander la résiliation selon les modalités suivantes : ${v(data.modalitesResiliation)}.`,
    );
    p(
      "La résiliation n’efface pas les sommes dues au titre des services fournis avant sa prise d’effet.",
    );

    title("ARTICLE 12 — RESPONSABILITÉ ET FORCE MAJEURE");
    p(
      "Chaque partie répond des dommages directs résultant de ses propres manquements contractuels, dans les limites autorisées par la réglementation. Aucune partie ne pourra être tenue responsable d’un retard ou d’une inexécution résultant d’un cas de force majeure reconnu par la réglementation applicable.",
    );

    title("ARTICLE 13 — MODIFICATION DU CONTRAT");
    p(
      "Toute modification du présent contrat ou de la fiche de souscription devra faire l’objet d’un accord écrit entre les parties.",
    );

    title("ARTICLE 14 — DROIT APPLICABLE ET LITIGES");
    p(
      "Le présent contrat est soumis au droit applicable en République du Sénégal. Les parties rechercheront une solution amiable à tout différend. À défaut d’accord, le litige sera soumis aux juridictions compétentes conformément aux règles applicables.",
    );

    title("ARTICLE 15 — DISPOSITIONS FINALES");
    p(
      "Le présent contrat et sa fiche de souscription constituent l’accord des parties concernant son objet. Il est établi en deux exemplaires originaux, un pour chaque partie.",
    );
    p(`Fait à ${v(data.faitA)}, le ${v(data.dateContrat)}.`);
    doc.moveDown(0.6);
    const colW = (doc.page.width - doc.page.margins.left - doc.page.margins.right) / 2;
    const y = doc.y;
    doc.font("Helvetica-Bold").text("POUR MILLE SERVICES", doc.page.margins.left, y, {
      width: colW - 10,
    });
    doc.font("Helvetica-Bold").text("POUR LE CLIENT", doc.page.margins.left + colW, y, {
      width: colW - 10,
    });
    doc.moveDown(0.4);
    const y2 = doc.y;
    doc
      .font("Helvetica")
      .fontSize(9.5)
      .text(`Nom : ${v(data.msRepresentant)}`, doc.page.margins.left, y2, {
        width: colW - 10,
      });
    doc.text(`Nom : ${v(data.clientRepresentant)}`, doc.page.margins.left + colW, y2, {
      width: colW - 10,
    });
    const y3 = Math.max(doc.y, y2 + 16);
    doc.text(`Fonction : ${v(data.msFonction)}`, doc.page.margins.left, y3, {
      width: colW - 10,
    });
    doc.text(`Fonction : ${v(data.clientFonction)}`, doc.page.margins.left + colW, y3, {
      width: colW - 10,
    });
    doc.moveDown(1.2);
    doc.text("Signature et cachet :", doc.page.margins.left, doc.y, {
      width: colW - 10,
    });
    doc.text("Signature et cachet :", doc.page.margins.left + colW, doc.y - 12, {
      width: colW - 10,
    });

    doc.moveDown(1.5);
    title("ANNEXE — RÉCAPITULATIF DES SERVICES RETENUS");
    line("Services / modules inclus :", data.servicesAnnexe || data.servicesRetenus);
    line("Options / prestations complémentaires :", data.optionsAnnexe || data.optionsComplementaires);
    line("Limites ou volumes convenus :", data.limitesAnnexe);
    line("Conditions particulières :", data.conditionsAnnexe || data.modalitesParticulieres);

    doc.end();
    return done;
  }
}
