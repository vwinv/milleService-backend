/** Affichage public d'un avis client.
 *  Si anonyme=true, on renvoie quand même le vrai nom / photo :
 *  le client (app / site) applique un blur pour les rendre illisibles.
 */

export function formatAvisPublicNom(opts: {
  prenom?: string | null;
  nom?: string | null;
}): string {
  const prenom = (opts.prenom ?? "").trim();
  const nom = (opts.nom ?? "").trim();
  if (!prenom && !nom) return "Client";
  if (prenom && nom) {
    return `${prenom} ${nom.charAt(0).toUpperCase()}.`;
  }
  return prenom || nom;
}

export function formatAvisPublicAvatar(opts: {
  avatarUrl?: string | null;
}): string | null {
  const url = opts.avatarUrl?.trim();
  return url && url.length > 0 ? url : null;
}
