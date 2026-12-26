import {
  type AccessDenial,
  accessDenial,
  type AccessRule,
  chooseMembership,
  ownedSellerId,
} from '@app/domain';
import type { AccessToken, AuthProvider } from '@app/providers';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import type { LoadedAccount, Membership } from './accounts.ts';
import { errorBodySchema, HttpError, signInRequired } from './errors.ts';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Who may use the route. Every route under /v1 must say so. */
    access?: AccessRule;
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

export interface AccessOptions {
  auth: AuthProvider;
  loadAccount: (userId: string) => Promise<LoadedAccount | undefined>;
  adminsNeedSecondFactor: boolean;
}

/**
 * Checks every request to the routes in this scope, before its body is read. A route without an access
 * rule stops the API from starting, so none can be left open by accident.
 */
export function requireAccess(app: FastifyInstance, options: AccessOptions): void {
  app.addHook('onRoute', (route) => {
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(`${String(route.method)} ${route.url} does not say who may use it`);
    }
    if (access.who === 'anyone') return;
    const { minLevel = 0 } = access;
    const needs = minLevel > 0 && `The person needs verificationLevel ${minLevel} or more.`;
    route.schema = {
      ...route.schema,
      description: [route.schema?.description, needs].filter(Boolean).join(' '),
      security: [{ bearerAuth: [] }],
      response: {
        400: errorBodySchema,
        401: errorBodySchema,
        403: errorBodySchema,
        500: errorBodySchema,
        503: errorBodySchema,
        ...(route.schema?.response as Record<string, unknown> | undefined),
      },
    };
  });

  app.addHook('onRequest', async (req) => {
    const { access } = req.routeOptions.config;
    if (access === undefined) throw new Error('A route without an access rule was reached');
    if (access.who === 'anyone') return;
    const token = /^Bearer +([^ ]+) *$/i.exec(req.headers.authorization ?? '')?.[1];
    if (token === undefined) throw signInRequired();
    const claims = await options.auth.verifyToken(token);
    let account = await options.loadAccount(claims.userId);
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
    signedIn.set(req, { token, claims, account });
  });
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
