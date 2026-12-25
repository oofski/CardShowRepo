/** 0 = new, 1 = email and phone, 2 = also ID and payout account, 3 = trusted (PRD TRUST-2). */
export type VerificationLevel = 0 | 1 | 2 | 3;

export interface VerificationFacts {
  emailConfirmed: boolean;
  phoneConfirmed: boolean;
  /** The payment provider has checked the ID and the payout account. */
  payoutsEnabled: boolean;
  trustedByAdmin: boolean;
  completedSales: number;
}

/** Each level needs the one below it, so losing a fact can cost more than one level. */
export function verificationLevel(
  facts: VerificationFacts,
  trustedLevel: { completedSales: number | null },
): VerificationLevel {
  if (!facts.emailConfirmed || !facts.phoneConfirmed) return 0;
  if (!facts.payoutsEnabled) return 1;
  const earned =
    trustedLevel.completedSales !== null && facts.completedSales >= trustedLevel.completedSales;
  return facts.trustedByAdmin || earned ? 3 : 2;
}
