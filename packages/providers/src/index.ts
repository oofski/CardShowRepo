// Interfaces and adapters for outside services. Later: payments (M5), comps (M6).
export {
  type AccessToken,
  type AuthProvider,
  type ConfirmedContacts,
  createSupabaseAuth,
  InvalidTokenError,
} from './auth.ts';
export { ProviderUnavailableError } from './errors.ts';
export type { CertAnswer, CertRecord, GraderProvider } from './graders.ts';
export { createStubPayoutProvider, type PayoutProvider } from './payouts.ts';
export { createSupabaseStorage, PHOTO_BUCKET, type PhotoStorage } from './storage.ts';
