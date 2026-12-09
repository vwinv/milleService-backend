import { Injectable } from "@nestjs/common";
import PDFKit from "pdfkit";
import type { ContratSalariePdfData } from "./contrat-salarie.types.js";

const PDFDocument =
  (PDFKit as unknown as { default?: typeof PDFKit }).default ?? PDFKit;

@Injectable()
export class ContratSalariePdfService {
  async buildPdfBuffer(data: ContratSalariePdfData): Promise<Buffer> {
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 48, bottom: 48, left: 48, right: 48 },
      info: {
        Title: `Contrat de travail — ${data.salarieNom}`,
        Author: "Mille Services",
        Subject: data.reference,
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
      doc.moveDown(0.35);
      doc.font("Helvetica-Bold").fontSize(11).fillColor("#020B51").text(text);
      doc.moveDown(0.2);
      doc.font("Helvetica").fontSize(9.5).fillColor("#1a1a1a");
    };

    const p = (text: string) => {
      doc.font("Helvetica").fontSize(9.5).fillColor("#1a1a1a").text(text, {
        align: "justify",
        lineGap: 1.4,
      });
      doc.moveDown(0.28);
    };

    const line = (label: string, value: string) => {
      doc
        .font("Helvetica-Bold")
        .fontSize(9.5)
        .fillColor("#1a1a1a")
        .text(`${label} `, { continued: true });
      doc.font("Helvetica").text(v(value));
      doc.moveDown(0.12);
    };

    const fonctionLabel =
      data.fonction === "SUPERVISEUR"
        ? "Superviseur Mille Services"
        : "Prestataire Mille Services";

    doc
      .font("Helvetica-Bold")
      .fontSize(14)
      .fillColor("#020B51")
      .text("CONTRAT DE TRAVAIL", { align: "center" });
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .text("SALARIÉ MILLE SERVICES — SUPERVISEUR OU PRESTATAIRE", {
        align: "center",
      });
    doc.moveDown(0.25);
    doc
      .font("Helvetica")
      .fontSize(9)
      .fillColor("#5B6180")
      .text(`Réf. ${v(data.reference)}`, { align: "center" });
    doc.moveDown(0.7);

    title("ENTRE LES SOUSSIGNÉS");
    p(
      `MILLE SERVICES, société de droit sénégalais, dont le siège social est situé à ${v(data.msSiege)}, immatriculée au RCCM sous le numéro ${v(data.msRccm)} et identifiée sous le NINEA ${v(data.msNinea)}, représentée par ${v(data.msRepresentant)}, agissant en qualité de ${v(data.msFonction)}, ci-après désignée « l'Employeur » ;`,
    );
    p(
      `ET\nMonsieur / Madame ${v(data.salarieNom)}, né(e) le ${v(data.dateNaissance)} à ${v(data.lieuNaissance)}, domicilié(e) à ${v(data.adresse)}, titulaire de la pièce d'identité numéro ${v(data.pieceIdentite)}, ci-après désigné(e) « le Salarié ».`,
    );

    title("ARTICLE 1 — OBJET ET FONCTION");
    p(
      `Le présent contrat a pour objet de définir les conditions d'emploi du Salarié au sein de Mille Services. Fonction occupée : ${fonctionLabel}. Le Salarié exerce les missions correspondant à sa fonction, telles que précisées dans la fiche de fonction annexée au présent contrat.`,
    );

    title("ARTICLE 2 — NATURE ET DURÉE DU CONTRAT");
    p(
      `Le présent contrat est conclu sous la forme suivante : ${data.typeContrat === "CDD" ? "Contrat à durée déterminée (CDD)" : "Contrat à durée indéterminée (CDI)"}.`,
    );
    line("Date de prise de fonction :", data.datePriseFonction);
    if (data.typeContrat === "CDD") {
      line("Date de fin prévue :", data.dateFinCdd);
    }
    line("Période d'essai :", data.periodeEssai);
    p(
      "La durée, le renouvellement, la période d'essai et la rupture du contrat sont soumis aux dispositions légales et conventionnelles applicables au Sénégal.",
    );

    title("ARTICLE 3 — LIEU DE TRAVAIL ET ORGANISATION");
    line("Lieu / zone d'intervention :", data.lieuTravail);
    line("Horaires / planning :", data.horaires);
    p(
      "Le Salarié est informé de ses missions par les responsables désignés et par les outils de communication de Mille Services. Toute absence ou indisponibilité doit être signalée dans les meilleurs délais selon la procédure interne.",
    );

    title("ARTICLE 4 — RÉMUNÉRATION MENSUELLE");
    line("Salaire mensuel brut :", `${v(data.salaireMensuel)} FCFA`);
    line("Indemnités / primes éventuelles :", data.indemnites);
    line("Avantages éventuels :", data.avantages);
    line("Date et mode de paiement :", data.modePaiement);
    p(
      "La rémunération et ses éléments seront précisés conformément aux dispositions légales et conventionnelles applicables. Toute modification fera l'objet d'un écrit.",
    );

    doc.addPage();
    title("ARTICLE 5 — MISSIONS ET OBLIGATIONS PROFESSIONNELLES");
    p(
      "Le Salarié s'engage à exécuter ses fonctions avec sérieux, diligence, loyauté et professionnalisme, à respecter les procédures internes, les consignes de sécurité, les délais et les standards de qualité de Mille Services. Il doit communiquer de manière professionnelle avec les clients, les superviseurs, les prestataires et les autres interlocuteurs de l'entreprise, rendre compte de son activité et signaler sans délai toute difficulté ou tout incident.",
    );

    title("ARTICLE 6 — UTILISATION DE LA PLATEFORME");
    p(
      "Dans le cadre de ses fonctions, le Salarié peut être amené à utiliser la plateforme Mille Services. Les identifiants sont personnels et confidentiels. Le Salarié s'interdit de les partager, de consulter des informations auxquelles il n'est pas autorisé à accéder ou d'utiliser la plateforme à des fins étrangères à ses fonctions.",
    );

    title("ARTICLE 7 — QUALITÉ, SUIVI ET CONTRÔLE");
    p(
      "Le Salarié respecte les standards de qualité et les procédures définis par Mille Services. Son activité peut faire l'objet d'un suivi. Toute vérification, mesure disciplinaire ou décision concernant le Salarié doit être mise en œuvre dans le respect de la législation du travail.",
    );

    title("ARTICLE 8 — CONFIDENTIALITÉ");
    p(
      "Le Salarié est tenu à une obligation de confidentialité concernant les informations auxquelles il accède dans le cadre de son emploi. Cette obligation continue de s'appliquer après la fin du contrat, dans les limites prévues par la loi.",
    );

    title("ARTICLE 9 — PROTECTION DES DONNÉES PERSONNELLES");
    p(
      "Le Salarié utilise les données personnelles uniquement pour les besoins de ses fonctions. Toute perte, divulgation ou utilisation non autorisée de données doit être signalée immédiatement.",
    );

    title("ARTICLE 10 — MATÉRIEL ET OUTILS DE TRAVAIL");
    p(
      "Tout matériel, équipement, document ou accès mis à la disposition du Salarié demeure la propriété de Mille Services. À la fin du contrat, le Salarié restitue les équipements et cesse d'utiliser les accès attribués.",
    );

    title("ARTICLE 11 — COMPORTEMENT PROFESSIONNEL");
    p(
      "Le Salarié s'engage notamment à : respecter clients et collègues ; ne pas falsifier les rapports ; ne pas percevoir de paiement ou avantage personnel non autorisé ; ne pas détourner de demandes ou de ressources ; ne pas divulguer d'informations confidentielles ; ne pas adopter de comportement frauduleux.",
    );

    title("ARTICLE 12 À 15 — CONGÉS, SANTÉ, FIN DU CONTRAT, DROIT APPLICABLE");
    p(
      "Les congés, absences, santé et sécurité, fin du contrat et litiges sont régis par le droit du travail applicable en République du Sénégal et les procédures internes communiquées au Salarié.",
    );

    title("ARTICLE 16 — DISPOSITIONS FINALES");
    p(
      "Le présent contrat, sa fiche de fonction et ses éventuelles annexes constituent les documents contractuels applicables. Il est établi en deux exemplaires originaux, un pour chaque partie.",
    );
    p(`Fait à ${v(data.lieuSignature)}, le ${v(data.dateSignature)}.`);
    doc.moveDown(0.6);

    const leftX = doc.page.margins.left;
    const midX = doc.page.width / 2 + 8;
    const sigTop = doc.y;

    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#1a1a1a");
    doc.text("POUR MILLE SERVICES", leftX, sigTop, { width: 220 });
    doc.text("LE SALARIÉ", midX, sigTop, { width: 220 });

    doc.font("Helvetica").fontSize(9);
    doc.text(`Nom : ${v(data.msRepresentant)}`, leftX, sigTop + 18, {
      width: 220,
    });
    doc.text(`Fonction : ${v(data.msFonction)}`, leftX, sigTop + 32, {
      width: 220,
    });
    doc.text("Signature / cachet :", leftX, sigTop + 50, { width: 220 });

    doc.text(`Nom : ${v(data.salarieNom)}`, midX, sigTop + 18, { width: 220 });
    doc.text("Mention « Lu et approuvé »", midX, sigTop + 32, { width: 220 });
    doc.text("Signature :", midX, sigTop + 50, { width: 220 });

    if (data.signatureImage && data.signatureImage.length > 0) {
      try {
        doc.image(data.signatureImage, midX, sigTop + 64, {
          fit: [200, 70],
        });
        doc
          .font("Helvetica")
          .fontSize(8)
          .fillColor("#127A45")
          .text("Signé électroniquement", midX, sigTop + 138, { width: 220 });
      } catch {
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor("#8A5A00")
          .text("(Signature jointe — aperçu indisponible)", midX, sigTop + 64, {
            width: 220,
          });
      }
    } else {
      doc
        .moveTo(midX, sigTop + 100)
        .lineTo(midX + 180, sigTop + 100)
        .strokeColor("#C3C7D9")
        .stroke();
    }

    doc.y = Math.max(doc.y, sigTop + 160);
    doc.moveDown(0.8);

    doc.addPage();
    doc
      .font("Helvetica-Bold")
      .fontSize(12)
      .fillColor("#020B51")
      .text("ANNEXE 1 — FICHE DE FONCTION", { align: "center" });
    doc.moveDown(0.5);
    if (data.fonction === "SUPERVISEUR") {
      title("A. FONCTION : SUPERVISEUR MILLE SERVICES");
      p(
        "Le superviseur assure la coordination opérationnelle et le suivi des demandes de prestations. Il constitue l'interlocuteur opérationnel entre les clients, les prestataires et les responsables de Mille Services.",
      );
      p(
        "Missions principales : consulter et qualifier les demandes ; contacter le client si besoin ; affecter les prestataires ; suivre les statuts ; contrôler états des lieux et rapports ; signaler incidents ; assurer le reporting.",
      );
    } else {
      title("B. FONCTION : PRESTATAIRE MILLE SERVICES");
      p(
        "Le prestataire salarié réalise les prestations qui lui sont attribuées par Mille Services, selon les instructions, les exigences de qualité et les règles de sécurité applicables.",
      );
      p(
        "Missions principales : confirmer disponibilité ; se présenter sur site ; réaliser la prestation ; remplir l'état des lieux ; transmettre le rapport ; signaler les incidents ; mettre à jour le statut ; préserver la confidentialité.",
      );
    }

    title("C. PARAMÈTRES PARTICULIERS DU POSTE");
    line("Intitulé exact du poste :", fonctionLabel);
    line("Responsable hiérarchique :", data.responsableHierarchique);
    line("Lieu / zone d'affectation :", data.lieuTravail);
    line("Horaires / planning :", data.horaires);
    line("Salaire mensuel brut convenu :", `${v(data.salaireMensuel)} FCFA`);
    line("Primes / indemnités / avantages :", `${v(data.indemnites)} / ${v(data.avantages)}`);

    doc.end();
    return done;
  }
}
