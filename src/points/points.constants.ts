export const POINT_VALUE_FCFA = 100;
export const REFERRAL_POINTS = 10;
export const PRESTATION_POINTS = 1;

export function reservationReference(prestationId: string): string {
  return `reserve:${prestationId}`;
}
