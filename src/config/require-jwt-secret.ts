/**
 * Secret JWT obligatoire : pas de valeur de repli connue en code.
 */
export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim() ?? "";
  if (secret.length < 32) {
    throw new Error(
      "JWT_SECRET manquant ou trop court (min. 32 caractères). " +
        "Définissez-le dans l’environnement avant de démarrer l’API.",
    );
  }
  if (
    secret === "change-me-in-production" ||
    secret.toLowerCase().includes("change-me")
  ) {
    throw new Error(
      "JWT_SECRET invalide : remplacez la valeur placeholder par un secret aléatoire fort.",
    );
  }
  return secret;
}

/** True si les offres payantes prestataire sont actives. Défaut : false (tout gratuit). */
export function arePrestataireOffresEnabled(): boolean {
  const raw = process.env.OFFRES_PRESTATAIRE_ENABLED?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}
