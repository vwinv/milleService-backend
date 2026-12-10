export type PaymentProvider = "paydunya" | "touchpay" | "samirpay";

/**
 * Choix du prestataire de paiement actif.
 * - `PAYMENT_PROVIDER=paydunya|touchpay|samirpay` force le choix ;
 * - sinon : TouchPay → PayDunya → SamirPay (premier configuré).
 */
export function resolvePaymentProvider(configured: {
  paydunya: boolean;
  touchpay: boolean;
  samirpay: boolean;
}): PaymentProvider | null {
  const forced = process.env.PAYMENT_PROVIDER?.trim().toLowerCase();
  if (
    (forced === "paydunya" ||
      forced === "touchpay" ||
      forced === "samirpay") &&
    configured[forced]
  ) {
    return forced;
  }
  if (configured.touchpay) return "touchpay";
  if (configured.paydunya) return "paydunya";
  if (configured.samirpay) return "samirpay";
  return null;
}
