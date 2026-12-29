import type { VerificationLevel } from './verification.ts';

export type SellerRole = 'owner' | 'staff';

export interface Account {
  id: string;
  status: 'active' | 'suspended';
  verificationLevel: VerificationLevel;
  isAdmin: boolean;
  /** Only sellers that may trade: not those whose owner is suspended. */
  memberships: readonly { sellerId: string; role: SellerRole }[];
  /** What keeps the collection of somebody without a shop. It is no shop, so it is in none of the memberships. */
  collector?: { sellerId: string } | undefined;
}

/** Someone can be signed in and have no account yet: they still have to confirm their age. */
export type Caller =
  | { signedIn: false }
  | {
      signedIn: true;
      account: Account | undefined;
    };

/** Who may use a route. 'seller_member' lets staff in too; the route still checks which seller. */
export interface AccessRule {
  who: 'anyone' | 'signed_in' | 'account' | 'seller_member' | 'seller_owner' | 'admin';
  minLevel?: VerificationLevel;
  /** Only for reading why, for answering it, and for signing out. */
  evenSuspended?: true;
  /** With 'seller_member': also somebody without a shop, for the cards of their own collection. */
  evenCollector?: true;
}

export type AccessDenial =
  | 'sign_in_required'
  | 'account_required'
  | 'account_suspended'
  | 'forbidden'
  | 'verification_required';

/** Why the caller may not use the route, or undefined when they may. */
export function accessDenial(rule: AccessRule, caller: Caller): AccessDenial | undefined {
  if (rule.who === 'anyone') return undefined;
  if (!caller.signedIn) return 'sign_in_required';
  const { account } = caller;
  if (account?.status === 'suspended' && rule.evenSuspended !== true) return 'account_suspended';
  if (rule.who === 'signed_in') return undefined;
  if (account === undefined) return 'account_required';
  if (rule.who === 'admin' && !account.isAdmin) return 'forbidden';
  if (rule.who === 'seller_owner' && ownedSellerId(account) === undefined) return 'forbidden';
  if (rule.who === 'seller_member' && account.memberships.length === 0) {
    if (rule.evenCollector !== true || account.collector === undefined) return 'forbidden';
  }
  if (account.verificationLevel < (rule.minLevel ?? 0)) return 'verification_required';
  return undefined;
}

export function ownedSellerId(account: Account): string | undefined {
  return account.memberships.find((membership) => membership.role === 'owner')?.sellerId;
}

/**
 * The seller that a request is for. Someone who belongs to several must name one. A silent default would
 * put the items of their employer into their own account.
 */
export function chooseMembership<M extends { sellerId: string }>(
  memberships: readonly M[],
  sellerId: string | undefined,
): M | 'seller_required' | 'not_found' {
  if (sellerId === undefined && memberships.length > 1) return 'seller_required';
  const wanted = sellerId ?? memberships[0]?.sellerId;
  return memberships.find((membership) => membership.sellerId === wanted) ?? 'not_found';
}
