export type RhContratKind = "SUPERVISEUR" | "PRESTATAIRE_INTERNE";

export type ContratSalariePdfData = {
  reference: string;
  fonction: "SUPERVISEUR" | "PRESTATAIRE";
  msSiege: string;
  msRccm: string;
  msNinea: string;
  msRepresentant: string;
  msFonction: string;
  salarieNom: string;
  dateNaissance: string;
  lieuNaissance: string;
  adresse: string;
  pieceIdentite: string;
  typeContrat: "CDI" | "CDD";
  datePriseFonction: string;
  dateFinCdd: string;
  periodeEssai: string;
  lieuTravail: string;
  horaires: string;
  salaireMensuel: string;
  indemnites: string;
  avantages: string;
  modePaiement: string;
  responsableHierarchique: string;
  lieuSignature: string;
  dateSignature: string;
  /** Image PNG/JPEG de la signature du salarié (optionnel). */
  signatureImage?: Buffer | null;
};
