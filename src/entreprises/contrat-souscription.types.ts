export type ContratSouscriptionData = {
  msSiege: string;
  msRccm: string;
  msNinea: string;
  msRepresentant: string;
  msFonction: string;
  clientNom: string;
  clientFormeJuridique: string;
  clientSiege: string;
  clientRccm: string;
  clientNinea: string;
  clientRepresentant: string;
  clientFonction: string;
  contactTelephone: string;
  contactEmail: string;
  offreName: string;
  servicesRetenus: string;
  nbSites: string;
  nbComptes: string;
  optionsComplementaires: string;
  dateDemarrage: string;
  dureeSouscription: string;
  montantAbonnement: string;
  montantHtTtc: string;
  fraisMiseEnService: string;
  periodiciteFacturation: string;
  delaiPaiement: string;
  modalitesParticulieres: string;
  datePriseEffet: string;
  dureeContrat: string;
  modalitesRenouvellement: string;
  modePaiement: string;
  modalitesReclamations: string;
  delaiMiseEnDemeure: string;
  modalitesResiliation: string;
  faitA: string;
  dateContrat: string;
  servicesAnnexe: string;
  optionsAnnexe: string;
  limitesAnnexe: string;
  conditionsAnnexe: string;
  referenceDossier: string;
};

export const CONTRAT_DATA_KEYS: (keyof ContratSouscriptionData)[] = [
  "msSiege",
  "msRccm",
  "msNinea",
  "msRepresentant",
  "msFonction",
  "clientNom",
  "clientFormeJuridique",
  "clientSiege",
  "clientRccm",
  "clientNinea",
  "clientRepresentant",
  "clientFonction",
  "contactTelephone",
  "contactEmail",
  "offreName",
  "servicesRetenus",
  "nbSites",
  "nbComptes",
  "optionsComplementaires",
  "dateDemarrage",
  "dureeSouscription",
  "montantAbonnement",
  "montantHtTtc",
  "fraisMiseEnService",
  "periodiciteFacturation",
  "delaiPaiement",
  "modalitesParticulieres",
  "datePriseEffet",
  "dureeContrat",
  "modalitesRenouvellement",
  "modePaiement",
  "modalitesReclamations",
  "delaiMiseEnDemeure",
  "modalitesResiliation",
  "faitA",
  "dateContrat",
  "servicesAnnexe",
  "optionsAnnexe",
  "limitesAnnexe",
  "conditionsAnnexe",
  "referenceDossier",
];
