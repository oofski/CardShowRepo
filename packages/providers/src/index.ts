// Interfaces and adapters for outside services. Later: graders (M2), payments (M5), comps (M6).
export {
  type AccessToken,
  type AuthProvider,
  type ConfirmedContacts,
  createSupabaseAuth,
  InvalidTokenError,
  ProviderUnavailableError,
} from './auth.ts';
export { createStubPayoutProvider, type PayoutProvider } from './payouts.ts';
