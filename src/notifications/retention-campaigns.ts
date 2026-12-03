/** Clés et contenus des campagnes rétention / marketing (stratégie Mille Services). */

export const RetentionCampaignKey = {
  WELCOME: "welcome",
  NO_DEMANDE_24H: "no_demande_24h",
  INACTIVITY_J1: "inactivity_j1",
  INACTIVITY_J3: "inactivity_j3",
  INACTIVITY_J7: "inactivity_j7",
  INACTIVITY_J15: "inactivity_j15",
  INACTIVITY_J30: "inactivity_j30",
  SERVICE_BROWSE_NUDGE: "service_browse_nudge",
} as const;

export type RetentionCampaignKeyValue =
  (typeof RetentionCampaignKey)[keyof typeof RetentionCampaignKey];

export const INACTIVITY_CAMPAIGN_KEYS = [
  RetentionCampaignKey.INACTIVITY_J1,
  RetentionCampaignKey.INACTIVITY_J3,
  RetentionCampaignKey.INACTIVITY_J7,
  RetentionCampaignKey.INACTIVITY_J15,
  RetentionCampaignKey.INACTIVITY_J30,
] as const;

/** Relances annulées / réinitialisées dès qu'une action significative a lieu. */
export const RESETABLE_ON_ACTIVITY_KEYS: string[] = [
  RetentionCampaignKey.NO_DEMANDE_24H,
  ...INACTIVITY_CAMPAIGN_KEYS,
];

export type CampaignKind = "transactional" | "marketing";

export interface CampaignCopy {
  title: string;
  body: string;
  type: string;
  kind: CampaignKind;
}

export const CAMPAIGN_COPY: Record<string, CampaignCopy> = {
  [RetentionCampaignKey.WELCOME]: {
    title: "Bienvenue sur Mille Services !",
    body: "Découvrez les prestations disponibles pour vous simplifier le quotidien.",
    type: "retention_welcome",
    kind: "transactional",
  },
  [RetentionCampaignKey.NO_DEMANDE_24H]: {
    title: "Vous n'avez pas encore essayé Mille Services ?",
    body: "Découvrez les prestations disponibles et faites votre première demande.",
    type: "retention_no_demande_24h",
    kind: "marketing",
  },
  [RetentionCampaignKey.INACTIVITY_J1]: {
    title: "Mille Services",
    body: "Avez-vous découvert tout ce que Mille Services peut faire pour vous ?",
    type: "retention_inactivity_j1",
    kind: "marketing",
  },
  [RetentionCampaignKey.INACTIVITY_J3]: {
    title: "Besoin d'un coup de main ?",
    body: "Un service pour vous simplifier la vie est peut-être à portée de main. Découvrez nos prestations !",
    type: "retention_inactivity_j3",
    kind: "marketing",
  },
  [RetentionCampaignKey.INACTIVITY_J7]: {
    title: "Votre quotidien mérite un peu plus de simplicité",
    body: "Retrouvez tous nos services directement sur Mille Services.",
    type: "retention_inactivity_j7",
    kind: "marketing",
  },
  [RetentionCampaignKey.INACTIVITY_J15]: {
    title: "Nous sommes toujours là pour vous",
    body: "Cela fait quelque temps que vous ne nous avez pas rendu visite. À bientôt sur Mille Services !",
    type: "retention_inactivity_j15",
    kind: "marketing",
  },
  [RetentionCampaignKey.INACTIVITY_J30]: {
    title: "Cela fait longtemps !",
    body: "Redécouvrez les services disponibles sur Mille Services.",
    type: "retention_inactivity_j30",
    kind: "marketing",
  },
  [RetentionCampaignKey.SERVICE_BROWSE_NUDGE]: {
    title: "Ce service vous intéresse ?",
    body: "Vous pouvez effectuer votre demande directement depuis l'application.",
    type: "retention_service_browse",
    kind: "marketing",
  },
};

/** Calendrier d'inactivité : délai min (ms) depuis lastActiveAt. */
export const INACTIVITY_SCHEDULE: Array<{
  key: (typeof INACTIVITY_CAMPAIGN_KEYS)[number];
  afterMs: number;
}> = [
  { key: RetentionCampaignKey.INACTIVITY_J1, afterMs: 1 * 24 * 60 * 60 * 1000 },
  { key: RetentionCampaignKey.INACTIVITY_J3, afterMs: 3 * 24 * 60 * 60 * 1000 },
  { key: RetentionCampaignKey.INACTIVITY_J7, afterMs: 7 * 24 * 60 * 60 * 1000 },
  { key: RetentionCampaignKey.INACTIVITY_J15, afterMs: 15 * 24 * 60 * 60 * 1000 },
  { key: RetentionCampaignKey.INACTIVITY_J30, afterMs: 30 * 24 * 60 * 60 * 1000 },
];

export const NO_DEMANDE_DELAY_MS = 24 * 60 * 60 * 1000;
/** Relance après consultation sans demande (quelques heures). */
export const SERVICE_BROWSE_NUDGE_DELAY_MS = 3 * 60 * 60 * 1000;

/** Max 2 push marketing / utilisateur / semaine glissante. */
export const MARKETING_MAX_PER_WEEK = 2;

/** Fenêtre d'envoi marketing (heure locale Afrique/Dakar = UTC). */
export const MARKETING_HOUR_START = 9;
export const MARKETING_HOUR_END = 20;

export function newOffreCampaignKey(offreId: string): string {
  return `new_offre:${offreId}`;
}

export function newServiceCampaignKey(serviceId: string): string {
  return `new_service:${serviceId}`;
}

export function copyForNewOffer(libelle: string): CampaignCopy {
  return {
    title: "Nouvelle offre sur Mille Services",
    body: `Découvrez « ${libelle} » — une nouveauté pour simplifier votre quotidien.`,
    type: "retention_new_offre",
    kind: "marketing",
  };
}

export function copyForNewService(libelle: string): CampaignCopy {
  return {
    title: "Nouvelle prestation sur Mille Services",
    body: `Découvrez notre nouvelle prestation : ${libelle}.`,
    type: "retention_new_service",
    kind: "marketing",
  };
}
