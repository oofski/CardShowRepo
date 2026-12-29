import { businessConfig } from '@app/config';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

import { ProviderUnavailableError } from './errors.ts';

/** Who signed in, according to an access token. */
export interface AccessToken {
  /** The id in Supabase Auth, and the id of our own account. */
  userId: string;
  /** As they were when the token was made. Being here does not mean that they are confirmed. */
  email: string | null;
  phone: string | null;
  /** They have proved it with a code from an app too, not longer ago than businessConfig allows. */
  hasSecondFactor: boolean;
  /** This sign-in, and not only another one of the same person, came from Microsoft. */
  cameWithMicrosoft: boolean;
  /** When this phone was signed in. The tokens that it gets after that keep the time. */
  signedInAt: Date;
  issuedAt: Date;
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
  /** Asks the provider whether this token still counts: InvalidTokenError when its session is over. */
  checkSession: (token: string) => Promise<void>;
  /** Ends all sign-ins of the owner of the token. The tokens that are out there still pass verifyToken(). */
  endSessions: (token: string) => Promise<void>;
  /** The same without the sign-in of this token itself. */
  endOtherSessions: (token: string) => Promise<void>;
  /** Asks the provider, as the owner of the token. Fails for a signed-out, banned or deleted user. */
  fetchConfirmedContacts: (token: string) => Promise<ConfirmedContacts>;
  /**
   * The same way. undefined: Microsoft has not named this person by their confirmed address, or does not stand up for it.
   */
  fetchMicrosoftContacts: (token: string) => Promise<ConfirmedContacts | undefined>;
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
  iat: z.number(),
  email: z.string(),
  phone: z.string(),
  role: z.literal('authenticated'),
  is_anonymous: z.literal(false),
  /** Set on a token for another company's app, through Supabase's OAuth server. */
  client_id: z.never().optional(),
  /** aal1 = a password or a code by mail. aal2 = also a second factor. */
  aal: z.unknown().optional(),
  /** How they have signed in, and when. A refresh keeps the times, so the session of an admin gets old. */
  amr: z.array(z.object({ method: z.string(), timestamp: z.number() })).catch([]),
  /** Every way that they have ever used. Only Supabase writes it, and it is the same in all of their sign-ins. */
  app_metadata: z.object({ providers: z.array(z.string()) }).catch({ providers: [] }),
});

/** What Supabase calls Microsoft. */
const MICROSOFT = 'azure';

/**
 * What Microsoft says about the domain of the address: it belongs to the directory that the person is from. Without this
 * claim Supabase believes every address, and we do not (D72). Microsoft writes it as a yes or as a 1.
 */
const VOUCHED = new Set<unknown>([true, 'true', 1, '1']);

const userSchema = z.object({
  id: z.uuid(),
  email: z.string().nullish(),
  email_confirmed_at: z.coerce.date().nullish(),
  phone: z.string().nullish(),
  phone_confirmed_at: z.coerce.date().nullish(),
  /** What each provider has said about them. People cannot edit it. */
  identities: z
    .array(
      z.object({
        provider: z.string(),
        identity_data: z
          .object({
            email: z.string().nullish(),
            custom_claims: z.object({ xms_edov: z.unknown() }).nullish().catch(null),
          })
          .nullish(),
      }),
    )
    .nullish(),
});
type AuthUser = z.infer<typeof userSchema>;

const sessionOverSchema = z.object({ error_code: z.literal('session_not_found') });

const settingsSchema = z.object({
  mailer_autoconfirm: z.boolean(),
  phone_autoconfirm: z.boolean(),
  external: z.object({ anonymous_users: z.boolean() }),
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

/** No longer, says Supabase, so that a key that was revoked stops working. */
const KEYS_ARE_NEW_MS = 10 * 60_000;
/** While Supabase is away: as long as a token lives. Otherwise nobody could go on after ten minutes. */
const KEYS_COUNT_MS = 60 * 60_000;
/** How often a token with an unknown key id makes us look for new keys. Anyone can make one up. */
const LOOK_FOR_NEW_KEY_MS = 30_000;
const ASK_AGAIN_MS = 10_000;

export interface SupabaseAuthOptions {
  /** Also the issuer of the tokens: https://<project>.supabase.co/auth/v1, no slash at the end. */
  url: string;
  /** sb_publishable_... Not a secret, and it gives no rights of its own. */
  publishableKey: string;
}

export function createSupabaseAuth({ url, publishableKey }: SupabaseAuthOptions): AuthProvider {
  // Once it has keys it never asks again by itself. findKey() decides that.
  const keys = createRemoteJWKSet(new URL(`${url}/.well-known/jwks.json`), {
    cacheMaxAge: Infinity,
    cooldownDuration: Infinity,
    timeoutDuration: 3_000,
  });
  let fetchedAt = -Infinity;
  let failure: { at: number; error: unknown } | undefined;

  const recentFailure = () =>
    failure !== undefined && Date.now() - failure.at < ASK_AGAIN_MS ? failure : undefined;

  /** Requests at the same moment share one fetch. */
  async function fetchKeys(): Promise<void> {
    try {
      await keys.reload();
      fetchedAt = Date.now();
      failure = undefined;
    } catch (error) {
      failure = { at: Date.now(), error };
      throw error;
    }
  }

  const findKey: JWTVerifyGetKey = async (header, token) => {
    const age = Date.now() - fetchedAt;
    if (age >= KEYS_COUNT_MS) {
      // Supabase said nothing for three seconds. Nobody waits for that again, not even for a public page.
      const recent = recentFailure();
      if (recent?.error instanceof errors.JWKSTimeout) throw recent.error;
      await fetchKeys();
    } else if (age >= KEYS_ARE_NEW_MS && recentFailure() === undefined && !keys.reloading) {
      await fetchKeys().catch(() => undefined); // the old ones still count
    }
    try {
      return await keys(header, token);
    } catch (error) {
      if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
      if (Date.now() - fetchedAt < LOOK_FOR_NEW_KEY_MS) throw error;
      // Nobody can say now whether it is a new key, so it is not the fault of the caller.
      const recent = recentFailure();
      if (recent !== undefined) throw recent.error;
      await fetchKeys();
      return keys(header, token);
    }
  };

  async function ask(
    method: 'GET' | 'POST',
    path: string,
    token?: string,
  ): Promise<{ status: number; body: unknown }> {
    try {
      const response = await fetch(`${url}${path}`, {
        method,
        headers: {
          apikey: publishableKey,
          ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      const { status } = response;
      return { status, body: status === 204 ? undefined : await response.json() };
    } catch (error) {
      throw unavailable(error);
    }
  }

  async function fetchUser(token: string): Promise<AuthUser> {
    const { status, body } = await ask('GET', '/user', token);
    // 403 is about the token, the session or the user. 401 is about our own key.
    if (status === 403) throw new InvalidTokenError();
    return parseAnswer(userSchema, status, body);
  }

  async function logOut(token: string, scope: 'global' | 'others'): Promise<void> {
    const { status, body } = await ask('POST', `/logout?scope=${scope}`, token);
    if (status === 204) return;
    // It was done before, and we did not hear of it. The others go on when only this one is over.
    if (scope === 'global' && sessionOverSchema.safeParse(body).success) return;
    if (status === 403) throw new InvalidTokenError();
    throw unavailable(new Error(`HTTP ${status}`));
  }

  return {
    async verifyToken(token) {
      let payload: unknown;
      try {
        ({ payload } = await jwtVerify(token, findKey, {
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
      const { sub, iat, email, phone, aal, amr, app_metadata } = claims.data;
      return {
        userId: sub,
        email: email || null,
        phone: withPlus(phone),
        hasSecondFactor: aal === 'aal2' && amr.some(isCodeOfToday),
        // The first is true for every sign-in of an account that Microsoft was used for once, also for an older one that
        // somebody else can still have on their phone. The second is about this one.
        cameWithMicrosoft:
          app_metadata.providers.includes(MICROSOFT) &&
          amr.some(({ method }) => method === 'oauth'),
        signedInAt: new Date(Math.min(iat, ...amr.map(({ timestamp }) => timestamp)) * 1_000),
        issuedAt: new Date(iat * 1_000),
      };
    },

    async checkSession(token) {
      await fetchUser(token);
    },

    endSessions: (token) => logOut(token, 'global'),
    endOtherSessions: (token) => logOut(token, 'others'),

    async fetchConfirmedContacts(token) {
      return confirmedIn(await fetchUser(token));
    },

    async fetchMicrosoftContacts(token) {
      const user = await fetchUser(token);
      const contacts = confirmedIn(user);
      const email = contacts.email?.toLowerCase();
      const isNamed = user.identities?.some(
        ({ provider, identity_data: said }) =>
          provider === MICROSOFT &&
          said?.email?.toLowerCase() === email &&
          VOUCHED.has(said?.custom_claims?.xms_edov),
      );
      return email !== undefined && isNamed === true ? contacts : undefined;
    },

    async findProblems() {
      const problems: string[] = [];
      try {
        await fetchKeys();
      } catch (error) {
        throw unavailable(error);
      }
      if (!keys.jwks()?.keys.some((key) => ALGORITHMS.includes(key.alg ?? ''))) {
        problems.push('it signs with the old shared secret, so every token is refused');
      }
      const { status, body } = await ask('GET', '/settings');
      const settings = parseAnswer(settingsSchema, status, body);
      if (settings.mailer_autoconfirm) problems.push('it does not confirm email addresses');
      if (settings.phone_autoconfirm) problems.push('it does not confirm phone numbers');
      if (settings.external.anonymous_users) problems.push('it lets people in without an account');
      return problems;
    },
  };
}

function confirmedIn(user: AuthUser): ConfirmedContacts {
  const emailConfirmedAt = (user.email && user.email_confirmed_at) || null;
  const phoneConfirmedAt = (user.phone && user.phone_confirmed_at) || null;
  return {
    email: emailConfirmedAt === null ? null : (user.email ?? null),
    emailConfirmedAt,
    phone: phoneConfirmedAt === null ? null : withPlus(user.phone),
    phoneConfirmedAt,
  };
}

/** The code from an app that an admin has typed. */
function isCodeOfToday({ method, timestamp }: { method: string; timestamp: number }): boolean {
  const hours = (Date.now() / 1_000 - timestamp) / 3_600;
  return method === 'totp' && hours < businessConfig.moderation.secondFactorHours;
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
