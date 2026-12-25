import type { VerificationLevel } from './verification.ts';

export type SellerRole = 'owner' | 'staff';

export interface Account {
  id: string;
  status: 'active' | 'suspended';
  verificationLevel: VerificationLevel;
  isAdmin: boolean;
  /** Only sellers that may trade: not those whose owner is suspended. */
  memberships: readonly { sellerId: string; role: SellerRole }[];
}

/** Someone can be signed in and have no account yet: they still have to confirm their age. */
export type Caller =
  | { signedIn: false }
  | {
      signedIn: true;
      account: Account | undefined;
    };

/** Who may use a route. Staff pass as an account; what they may do for a seller depends on the item. */
export interface AccessRule {
  who: 'anyone' | 'signed_in' | 'account' | 'seller_owner' | 'admin';
  minLevel?: VerificationLevel;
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
  if (account?.status === 'suspended') return 'account_suspended';
  if (rule.who === 'signed_in') return undefined;
  if (account === undefined) return 'account_required';
  if (rule.who === 'admin' && !account.isAdmin) return 'forbidden';
  if (rule.who === 'seller_owner' && ownedSellerId(account) === undefined) return 'forbidden';
  if (account.verificationLevel < (rule.minLevel ?? 0)) return 'verification_required';
  return undefined;
}

export function ownedSellerId(account: Account): string | undefined {
  return account.memberships.find((membership) => membership.role === 'owner')?.sellerId;
}
