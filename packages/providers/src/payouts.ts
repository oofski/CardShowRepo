/** The service that checks a seller's identity and bank details and pays them. Stripe Connect in M5. */
export interface PayoutProvider {
  /**
   * Creates the seller's account at the provider. Called again with the same sellerId, it must return
   * the same account, because a request can be repeated or lose its reply.
   */
  createAccount: (seller: { sellerId: string }) => Promise<{ providerAccountId: string }>;
  /** A page of the provider where the seller enters their details. The link expires. */
  createOnboardingLink: (account: { providerAccountId: string }) => Promise<{ url: string }>;
}

/** Stands in until M5. Nobody can finish its onboarding, so payouts stay off. */
export function createStubPayoutProvider(): PayoutProvider {
  return {
    createAccount: async ({ sellerId }) => ({ providerAccountId: `stub_${sellerId}` }),
    createOnboardingLink: async ({ providerAccountId }) => ({
      url: `https://onboarding.invalid/${providerAccountId}`,
    }),
  };
}
