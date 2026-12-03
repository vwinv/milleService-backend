/** Somme des prix figés sur la demande. Null si une ligne n'a pas de prix. */
export function sumPrestationPricesFcfa(prices: unknown[]): number | null {
  if (prices.length === 0) return null;
  let sum = 0;
  for (const raw of prices) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    sum += n;
  }
  return Math.round(sum);
}

/** Prélèvement plateforme = taux × somme des prestations. */
export function computePlatformTakePrestationFcfa(
  baseWorkFcfa: number,
  rate: number,
): number {
  const work = Math.max(0, baseWorkFcfa);
  return Math.round(work * rate * 100) / 100;
}

export function computePrestationTotalToChargeFcfa(baseWorkFcfa: number): number {
  const work = baseWorkFcfa < 0 ? 0 : baseWorkFcfa;
  return Math.round(work);
}
