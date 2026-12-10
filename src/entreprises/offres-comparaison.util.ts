/**
 * Tableau comparatif des offres entreprises, généré à partir du contenu
 * des offres (prix, inclus, conditions, avantages) : une seule source de vérité,
 * toujours cohérent avec les colonnes affichées (une valeur par offre active).
 */

export type OffreComparable = {
  price: number | null;
  priceLabel: string;
  included: string[];
  conditions: string[];
  advantages: string[];
};

export type LigneComparaison = { libelle: string; valeurs: string[] };

const OUI = "✓";
const NON = "—";

function all(o: OffreComparable): string {
  return [...o.included, ...o.conditions, ...o.advantages].join(" | ");
}

function formatNumber(n: number): string {
  return n.toLocaleString("fr-FR").replace(/[\u202f\u00a0]/g, " ");
}

function hasItem(o: OffreComparable, re: RegExp): boolean {
  return re.test(all(o));
}

/** Pas de prix = offre négociée : on affiche « Sur mesure » quand rien n'est précisé. */
function fallbackCell(o: OffreComparable): string {
  return o.price == null ? "Sur mesure" : NON;
}

function boolCell(o: OffreComparable, re: RegExp): string {
  if (hasItem(o, re)) return OUI;
  return fallbackCell(o);
}

/** Quotas mensuels : une offre sans prix (sur devis) est dimensionnée à la demande. */
function quota(o: OffreComparable, re: RegExp): string {
  if (o.price == null) return "Sur mesure";
  const m = all(o).match(re);
  if (m?.[1]) return m[1];
  return NON;
}

function sites(o: OffreComparable): string {
  const text = all(o);
  if (/nombre de sites illimit|sites illimit/i.test(text)) return "Illimité";
  const upTo = text.match(/jusqu['’]à\s*(\d+)\s*sites?/i);
  if (upTo?.[1]) return `Jusqu'à ${upTo[1]}`;
  const exact = text.match(/(\d+)\s*sites?\b/i);
  if (exact?.[1]) return exact[1];
  return fallbackCell(o);
}

function delai(o: OffreComparable): string {
  const text = all(o);
  const under = text.match(/moins de\s*(\d+)\s*h/i);
  if (under?.[1]) return `< ${under[1]} h`;
  const within = text.match(/sous\s*(\d+)\s*h/i);
  if (within?.[1]) return `${within[1]} h`;
  return fallbackCell(o);
}

function remise(o: OffreComparable): string {
  const m = all(o).match(/tarif prestataire\s*[−–-]\s*(\d+)\s*%/i);
  if (m?.[1]) return `−${m[1]} %`;
  if (o.price == null) return "Négociée";
  return NON;
}

function pieces(o: OffreComparable): string {
  const text = all(o);
  const cover = text.match(
    /(?:couvert|couverture)[^|]*?(\d[\d\s]*\d)\s*(?:f\s*cfa|fcfa|f)\b/i,
  );
  if (cover?.[1]) {
    const n = Number(cover[1].replace(/\s/g, ""));
    if (Number.isFinite(n)) return `Jusqu'à ${formatNumber(n)} F / mois`;
  }
  if (/pi[eè]ces[^|]*(?:charge|frais) du client/i.test(text)) {
    return "À la charge du client";
  }
  if (o.price == null) return "Selon contrat";
  return NON;
}

function engagement(o: OffreComparable): string {
  const m = all(o).match(/engagement\s*(\d+)\s*mois/i);
  if (m?.[1]) return `${m[1]} mois`;
  return fallbackCell(o);
}

export function buildComparaison(offres: OffreComparable[]): LigneComparaison[] {
  if (!offres.length) return [];
  const row = (
    libelle: string,
    fn: (o: OffreComparable) => string,
  ): LigneComparaison => ({ libelle, valeurs: offres.map(fn) });

  return [
    row("Prix (HT / mois)", (o) =>
      o.price == null ? "Sur devis" : `${o.priceLabel} F`,
    ),
    row("Prestations par mois", (o) =>
      quota(o, /(\d+)\s*prestations?\s*par\s*mois/i),
    ),
    row("Interventions techniques par mois", (o) =>
      quota(o, /(\d+)\s*interventions?\s*techniques?\s*par\s*mois/i),
    ),
    row("Nombre de sites", sites),
    row("Entretien de la climatisation", (o) => boolCell(o, /climatisation/i)),
    row("Espace entreprise et collaborateurs", (o) =>
      boolCell(o, /espace entreprise/i),
    ),
    row("Gestionnaire de compte dédié", (o) => boolCell(o, /gestionnaire/i)),
    row("Équipe de prestataires dédiée", (o) =>
      boolCell(o, /[ée]quipe de prestataires d[ée]di[ée]e/i),
    ),
    row("Facture mensuelle unique", (o) =>
      boolCell(o, /facture mensuelle unique/i),
    ),
    row("Sécurité (vidéosurveillance, serrurerie)", (o) =>
      boolCell(o, /vid[ée]osurveillance|serrurerie/i),
    ),
    row("Délai d'intervention garanti", delai),
    row("Remise sur les interventions en plus", remise),
    row("Pièces de remplacement / change", pieces),
    row("Engagement", engagement),
  ];
}
