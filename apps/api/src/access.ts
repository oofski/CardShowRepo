import type { BusinessConfig, LimitedRoute } from '@app/config';
import {
  type AccessDenial,
  accessDenial,
  type AccessRule,
  chooseMembership,
  ownedSellerId,
} from '@app/domain';
import type { AccessToken, AuthProvider, PaymentProvider } from '@app/providers';
import type { FastifyContextConfig, FastifyInstance, FastifyRequest } from 'fastify';

import { answersFor, type LoadedAccount, type Membership } from './accounts.ts';
import type { NetworkReader } from './client-address.ts';
import {
  BusyError,
  errorBodySchema,
  HttpError,
  paymentsOff,
  signedOut,
  signInRequired,
  testingOver,
  TooManyRequestsError,
} from './errors.ts';
import type { Limiter } from './limits.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Who may use the route. Every route under /v1 must say so. */
    access?: AccessRule;
    /** A limit of its own, next to the one of the person. none = nobody is counted. */
    limit?: LimitedRoute | 'none';
    /** It begins something new that costs money, so it is refused while payments are off. */
    needsPayments?: true;
  }
  interface FastifySchema {
    /** Who may use the route, for a program that compares two versions of the document. */
    'x-who'?: string;
  }
}

/** What each of them means for the app is in openapi.ts. */
export const DENIALS: Record<
  Exclude<AccessDenial, 'sign_in_required'> | 'second_factor_required',
  string
> = {
  account_required: 'Create an account first',
  account_suspended: 'This account is suspended',
  forbidden: 'You are not allowed to do this',
  second_factor_required: 'Confirm your sign-in with your second factor first',
  verification_required: 'Your account needs a higher verification level for this',
};

export interface SignedIn {
  /** Only for asking the auth provider something as this person. Never log it. */
  token: string;
  claims: AccessToken;
  account: LoadedAccount | undefined;
}

/** Who made a request that was let in. Held weakly, so nothing has to clean it up. */
const signedIn = new WeakMap<FastifyRequest, SignedIn>();
/**
 * The admin at the door of the test world (D73). Behind it the request is one of their test person, so they stand in no other
 * map: on a page for everybody nobody would write over them there.
 */
const atDoor = new WeakMap<FastifyRequest, SignedIn>();

export interface AccessOptions {
  auth: AuthProvider;
  loadAccount: (userId: string) => Promise<LoadedAccount | undefined>;
  adminsNeedSecondFactor: boolean;
  limiter: Limiter;
  limits: BusinessConfig['limits'];
  /** The network that a stranger counts for. */
  networkFor: NetworkReader;
  payments: Pick<PaymentProvider, 'isOn'>;
  /** So many wait for the database that it is better to come back later. */
  isBusy: () => boolean;
  /**
   * For a door in front of a whole scope: everybody has to pass this rule, whatever a route says itself. Those ask again
   * for themselves behind it. Whoever may not pass gets testing_over, and adminAtDoor() says who may.
   */
  rule?: AccessRule | undefined;
  /** What verifyToken() of `auth` gets. Without this it is the token in the header. */
  tokenOf?: ((req: FastifyRequest) => string | undefined) | undefined;
}

const tokenInHeader = (req: FastifyRequest): string | undefined =>
  /^Bearer +([^ ]+) *$/i.exec(req.headers.authorization ?? '')?.[1];

/** The refusal of a door. The app can do something about the ones that it leaves as they are. */
const atTheDoor = (error: unknown): unknown =>
  error instanceof HttpError && error.statusCode !== 401 && error.statusCode !== 429
    ? testingOver()
    : error;

/** For whom a request counts. The gate takes turns between them. */
const callers = new WeakMap<FastifyRequest, string>();

export function callerOf(req: FastifyRequest): string {
  const caller = callers.get(req);
  if (caller === undefined) throw new Error('Nobody has counted this request');
  return caller;
}

/** Who sent a good token, also when they were refused. A stranger is not in here: they only count by their address. */
const people = new WeakMap<FastifyRequest, string>();
export const personOf = (req: FastifyRequest): string | undefined => people.get(req);

/** The clock of the auth provider can differ from ours, and a token has only whole seconds. */
const UNSURE_MS = 10_000;

/** Whoever has signed out on all phones has to sign in anew. Their tokens would count for up to an hour more. */
async function refuseIfOver(
  auth: AuthProvider,
  token: string,
  { signedInAt, issuedAt }: AccessToken,
  signedOutAt: Date,
): Promise<void> {
  const end = signedOutAt.getTime();
  if (signedInAt.getTime() < end - UNSURE_MS) throw signedOut();
  // From before or after the same moment: only the provider knows. It gives out no token for a sign-in that is over,
  // so the next one is clear.
  if (issuedAt.getTime() <= end + UNSURE_MS) await auth.checkSession(token);
}

/**
 * Checks every request to the routes in this scope, before its body is read. A route without an access
 * rule stops the API from starting, so none can be left open by accident.
 */
export function requireAccess(app: FastifyInstance, options: AccessOptions): void {
  const { rule, tokenOf = tokenInHeader } = options;
  /** What the route says, and at a door only what the door says. */
  const rulesOf = (req: FastifyRequest): FastifyContextConfig =>
    rule === undefined ? req.routeOptions.config : { access: rule };

  app.addHook('onRoute', (route) => {
    if (rule !== undefined) {
      // They are in the document already, without the door. And each of them can be refused there, also one for everybody.
      const refusals = Object.fromEntries(
        [401, 403, 429].map((status) => [status, errorBodySchema]),
      );
      const { response } = route.schema ?? {};
      const answers = { ...refusals, ...(response as Record<string, unknown> | undefined) };
      route.schema = { ...route.schema, hide: true, response: answers };
      return;
    }
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(`${String(route.method)} ${route.url} does not say who may use it`);
    }
    const { limit, needsPayments } = route.config ?? {};
    const { minLevel = 0 } = access;
    const isOpen = access.who === 'anyone';
    const takesBody = route.method === 'POST' || route.method === 'PUT' || route.method === 'PATCH';
    const description = [
      route.schema?.description,
      minLevel > 0 && `The person needs verificationLevel ${minLevel} or more.`,
      needsPayments && '409 payments_off: paying online is switched off at the moment.',
    ]
      .filter(Boolean)
      .join(' ');
    const refusals = [
      400,
      500,
      503,
      ...(limit === 'none' ? [] : [429]),
      ...(takesBody || route.schema?.body !== undefined ? [413, 415] : []),
      ...(isOpen ? [] : [401, 403]),
      ...(needsPayments ? [409] : []),
    ];
    route.schema = {
      ...route.schema,
      'x-who': minLevel > 0 ? `${access.who}, level ${minLevel}` : access.who,
      ...(description !== '' && { description }),
      ...(!isOpen && { security: [{ bearerAuth: [] }] }),
      response: {
        ...Object.fromEntries(refusals.map((status) => [status, errorBodySchema])),
        ...(route.schema?.response as Record<string, unknown> | undefined),
      },
    };
  });

  /** Counts the request, or refuses it before anything is looked up, so that a refusal tells nothing. */
  function count(req: FastifyRequest, userId: string | undefined): void {
    const { limit } = rulesOf(req);
    const { limits, limiter } = options;
    const network = userId === undefined ? options.networkFor(req) : undefined;
    const caller = userId ?? `from ${network?.name}`;
    if (rule === undefined) {
      callers.set(req, caller);
      if (userId !== undefined) people.set(req, userId);
    }
    if (limit === 'none' || network?.isOurs) return;
    const counts = [{ key: caller, limits: userId === undefined ? limits.address : limits.person }];
    if (userId !== undefined && limit !== undefined) {
      counts.push({ key: `${caller} ${limit}`, limits: limits.routes[limit] });
    }
    const seconds = limiter.take(counts);
    if (seconds > 0) throw new TooManyRequestsError(seconds);
  }

  async function check(req: FastifyRequest): Promise<void> {
    const { access, needsPayments } = rulesOf(req);
    if (access === undefined) throw new Error('A route without an access rule was reached');
    const token = tokenOf(req);
    const checked = token === undefined ? undefined : options.auth.verifyToken(token);
    const person = await checked?.catch((error: unknown) => {
      if (error instanceof HttpError) throw error; // a clear no, which only the test world has here
      return undefined;
    });
    count(req, person?.userId);
    // A write is somebody at a table who has sold a card. A page can be loaded again.
    if ((req.method === 'GET' || req.method === 'HEAD') && options.isBusy()) throw new BusyError();
    // Here the token only said for whom it counts: someone in a crowded hall has a limit of their own.
    if (access.who === 'anyone') return;
    if (token === undefined || checked === undefined) throw signInRequired();

    const claims = await checked; // fails when the token is no good
    let account = await options.loadAccount(claims.userId);
    const { signedOutAt = null } = account?.user ?? {};
    if (signedOutAt !== null) await refuseIfOver(options.auth, token, claims, signedOutAt);
    if (account?.isAdmin && options.adminsNeedSecondFactor && !claims.hasSecondFactor) {
      // Like everyone else, on every route: an admin can also change the show of someone else (D34).
      account = { ...account, isAdmin: false };
    }
    const denial = accessDenial(access, { signedIn: true, account });
    if (denial === 'sign_in_required') throw signInRequired();
    if (denial === 'forbidden' && access.who === 'admin' && account?.user.isAdmin) {
      throw new HttpError(403, 'second_factor_required', DENIALS.second_factor_required);
    }
    if (denial !== undefined) throw new HttpError(403, denial, DENIALS[denial]);
    // After a sign-out on this phone alone its token still counts. That is too long for somebody who can do so much.
    if (account?.isAdmin) await options.auth.checkSession(token);
    if (needsPayments && !options.payments.isOn) throw paymentsOff();
    (rule === undefined ? signedIn : atDoor).set(req, { token, claims, account });
  }

  app.addHook('onRequest', async (req) => {
    try {
      await check(req);
    } catch (error) {
      throw rule === undefined ? error : atTheDoor(error);
    }
  });
}

/** The admin whom the door has let through. */
export function adminAtDoor(req: FastifyRequest): LoadedAccount {
  const account = atDoor.get(req)?.account;
  if (account === undefined) throw new Error('Nobody has passed the door');
  return account;
}

export function signedInOf(req: FastifyRequest): SignedIn {
  const caller = signedIn.get(req);
  if (caller === undefined) throw new Error('This route does not require a sign-in');
  return caller;
}

/** The account of the caller, on a route that needs one. */
export function accountOf(req: FastifyRequest): LoadedAccount {
  const { account } = signedInOf(req);
  if (account === undefined) throw new Error('This route does not require an account');
  return account;
}

/** The seller account that the caller owns, on a route for owners. */
export function ownSellerIdOf(req: FastifyRequest): string {
  const sellerId = ownedSellerId(accountOf(req));
  if (sellerId === undefined) throw new Error('This route does not require a seller account');
  return sellerId;
}

/**
 * Whom the caller may act for on this route: their shops, and on a route that says evenCollector also what keeps
 * their own collection.
 */
export function actsFor(req: FastifyRequest): Membership[] {
  const account = accountOf(req);
  const isAlso = req.routeOptions.config.access?.evenCollector === true;
  return isAlso ? answersFor(account) : account.memberships;
}

/** The seller that a request is for, on a route for owners and staff. */
export function membershipOf(req: FastifyRequest, sellerId: string | undefined): Membership {
  const membership = chooseMembership(accountOf(req).memberships, sellerId);
  if (membership === 'seller_required') {
    throw new HttpError(
      400,
      'seller_required',
      'You belong to several sellers. Name one: sellerId',
    );
  }
  if (membership === 'not_found') throw new HttpError(404, 'not_found', 'There is no such seller');
  return membership;
}

/**
 * The same for offers and conversations, which somebody without a shop has about the cards of their collection too.
 * Whoever works for a shop and has a collection of their own has to name that.
 */
export function answererOf(req: FastifyRequest, sellerId: string | undefined): Membership {
  const { memberships, collector } = accountOf(req);
  const isTheirs =
    sellerId === undefined ? memberships.length === 0 : sellerId === collector?.sellerId;
  return isTheirs && collector !== undefined ? collector : membershipOf(req, sellerId);
}
