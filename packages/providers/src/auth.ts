import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { z } from 'zod';

import { ProviderUnavailableError } from './errors.ts';

/** Who signed in, according to an access token. */
export interface AccessToken {
  /** The id in Supabase Auth, and the id of our own account. */
  userId: string;
  /** As they were when the token was made. Being here does not mean that they are confirmed. */
  email: string | null;
  phone: string | null;
  /** They have proved it with something else than their password too, such as a code from an app. */
  hasSecondFactor: boolean;
}

/** Only what the person has proved to own: a value and its date are both set or both null. */
export interface ConfirmedContacts {
  email: string | null;
  emailConfirmedAt: Date | null;
  phone: string | null;
  phoneConfirmedAt: Date | null;
}

export interface AuthProvider {
  /** Checks a token without a request to the provider. A signed-out session passes until it expires. */
  verifyToken: (token: string) => Promise<AccessToken>;
  /** Asks the provider, as the owner of the token. Fails for a signed-out, banned or deleted user. */
  fetchConfirmedContacts: (token: string) => Promise<ConfirmedContacts>;
  /** Settings at the provider that would lock everyone out, or let them skip a confirmation. */
  findProblems: () => Promise<string[]>;
}

/** The caller has to sign in again. */
export class InvalidTokenError extends Error {
  constructor(cause?: unknown) {
    super('invalid access token', { cause });
    this.name = 'InvalidTokenError';
  }
}

/** Never add HS256: its key is a secret that can also create tokens. */
const ALGORITHMS = ['ES256', 'RS256'];

/** The only claims to rely on. People can edit user_metadata, email_verified included, themselves. */
const claimsSchema = z.object({
  sub: z.uuid(),
  email: z.string(),
  phone: z.string(),
  role: z.literal('authenticated'),
  is_anonymous: z.literal(false),
  /** Set on a token for another company's app, through Supabase's OAuth server. */
  client_id: z.never().optional(),
  /** aal1 = a password or a code by mail. aal2 = also a second factor. */
  aal: z.unknown().optional(),
});

const userSchema = z.object({
  id: z.uuid(),
  email: z.string().nullish(),
  email_confirmed_at: z.coerce.date().nullish(),
  phone: z.string().nullish(),
  phone_confirmed_at: z.coerce.date().nullish(),
});

const settingsSchema = z.object({
  mailer_autoconfirm: z.boolean(),
  phone_autoconfirm: z.boolean(),
});

/** Every other failure, such as a timeout or a broken key set, is not the caller's fault. */
const TOKEN_FAULTS = new Set<string>([
  errors.JWTExpired.code,
  errors.JWTClaimValidationFailed.code,
  errors.JWTInvalid.code,
  errors.JWSInvalid.code,
  errors.JWSSignatureVerificationFailed.code,
  errors.JOSEAlgNotAllowed.code,
  errors.JOSENotSupported.code,
  errors.JWKSNoMatchingKey.code,
  errors.JWKSMultipleMatchingKeys.code,
]);

export interface SupabaseAuthOptions {
  /** Also the issuer of the tokens: https://<project>.supabase.co/auth/v1, no slash at the end. */
  url: string;
  /** sb_publishable_... Not a secret, and it gives no rights of its own. */
  publishableKey: string;
}

export function createSupabaseAuth({ url, publishableKey }: SupabaseAuthOptions): AuthProvider {
  const keys = createRemoteJWKSet(new URL(`${url}/.well-known/jwks.json`), {
    cacheMaxAge: 10 * 60_000, // no longer, says Supabase, so that a revoked key stops working
    cooldownDuration: 30_000, // for tokens with a made-up key id
    timeoutDuration: 3_000,
  });

  async function get(path: string, token?: string): Promise<{ status: number; body: unknown }> {
    try {
      const response = await fetch(`${url}${path}`, {
        headers: {
          apikey: publishableKey,
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      return { status: response.status, body: await response.json() };
    } catch (error) {
      throw unavailable(error);
    }
  }

  return {
    async verifyToken(token) {
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, keys, {
          algorithms: ALGORITHMS,
          issuer: url,
          audience: 'authenticated',
          requiredClaims: ['exp', 'iat', 'sub'], // otherwise a token without exp never expires
          clockTolerance: 10,
        }));
      } catch (error) {
        if (error instanceof errors.JOSEError && TOKEN_FAULTS.has(error.code)) {
          throw new InvalidTokenError(error);
        }
        throw unavailable(error);
      }
      const claims = claimsSchema.safeParse(payload);
      if (!claims.success) throw new InvalidTokenError(claims.error);
      const { sub, email, phone, aal } = claims.data;
      return {
        userId: sub,
        email: email || null,
        phone: withPlus(phone),
        hasSecondFactor: aal === 'aal2',
      };
    },

    async fetchConfirmedContacts(token) {
      const { status, body } = await get('/user', token);
      // 403 is about the token, the session or the user. 401 is about our own key.
      if (status === 403) throw new InvalidTokenError();
      const user = parseAnswer(userSchema, status, body);
      const emailConfirmedAt = (user.email && user.email_confirmed_at) || null;
      const phoneConfirmedAt = (user.phone && user.phone_confirmed_at) || null;
      return {
        email: emailConfirmedAt === null ? null : (user.email ?? null),
        emailConfirmedAt,
        phone: phoneConfirmedAt === null ? null : withPlus(user.phone),
        phoneConfirmedAt,
      };
    },

    async findProblems() {
      const problems: string[] = [];
      try {
        await keys.reload();
      } catch (error) {
        throw unavailable(error);
      }
      if (!keys.jwks()?.keys.some((key) => ALGORITHMS.includes(key.alg ?? ''))) {
        problems.push('it signs with the old shared secret, so every token is refused');
      }
      const { status, body } = await get('/settings');
      const settings = parseAnswer(settingsSchema, status, body);
      if (settings.mailer_autoconfirm) problems.push('it does not confirm email addresses');
      if (settings.phone_autoconfirm) problems.push('it does not confirm phone numbers');
      return problems;
    },
  };
}

function unavailable(cause: unknown): ProviderUnavailableError {
  return new ProviderUnavailableError('Supabase Auth', cause);
}

function parseAnswer<T>(schema: z.ZodType<T>, status: number, body: unknown): T {
  const answer = status === 200 ? schema.safeParse(body) : undefined;
  if (!answer?.success) throw unavailable(answer?.error ?? new Error(`HTTP ${status}`));
  return answer.data;
}

/** Supabase leaves out the plus of an international number. */
function withPlus(phone: string | null | undefined): string | null {
  return phone ? `+${phone}` : null;
}
