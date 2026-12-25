import { describe, expect, it } from 'vitest';

import { type Account, accessDenial, type AccessRule, type Caller } from '../src/index.ts';

const USER: Account = {
  id: 'user',
  status: 'active',
  verificationLevel: 1,
  isAdmin: false,
  memberships: [],
};
const OWNER: Account = { ...USER, memberships: [{ sellerId: 'seller', role: 'owner' }] };
const STAFF: Account = { ...USER, memberships: [{ sellerId: 'seller', role: 'staff' }] };
const ADMIN: Account = { ...USER, isAdmin: true };

const CALLERS = {
  anonymous: { signedIn: false },
  newcomer: { signedIn: true, account: undefined },
  user: { signedIn: true, account: USER },
  staff: { signedIn: true, account: STAFF },
  owner: { signedIn: true, account: OWNER },
  admin: { signedIn: true, account: ADMIN },
  suspendedOwner: { signedIn: true, account: { ...OWNER, status: 'suspended' } },
  suspendedAdmin: { signedIn: true, account: { ...ADMIN, status: 'suspended' } },
} satisfies Record<string, Caller>;

type Expected = Record<keyof typeof CALLERS, ReturnType<typeof accessDenial>>;
const PUBLIC: Expected = {
  anonymous: undefined,
  newcomer: undefined,
  user: undefined,
  staff: undefined,
  owner: undefined,
  admin: undefined,
  suspendedOwner: undefined,
  suspendedAdmin: undefined,
};
const SIGNED_IN: Expected = {
  ...PUBLIC,
  anonymous: 'sign_in_required',
  suspendedOwner: 'account_suspended',
  suspendedAdmin: 'account_suspended',
};
const ACCOUNT: Expected = { ...SIGNED_IN, newcomer: 'account_required' };
const NOBODY: Expected = {
  ...ACCOUNT,
  user: 'forbidden',
  staff: 'forbidden',
  owner: 'forbidden',
  admin: 'forbidden',
};

describe.each<[AccessRule['who'], Expected]>([
  ['anyone', PUBLIC],
  ['signed_in', SIGNED_IN],
  ['account', ACCOUNT],
  ['seller_owner', { ...NOBODY, owner: undefined }],
  ['admin', { ...NOBODY, admin: undefined }],
])('a route for %s', (who, expected) => {
  it.each(Object.entries(CALLERS))('%s', (name, caller) => {
    expect(accessDenial({ who }, caller)).toBe(expected[name as keyof Expected]);
  });
});

it('asks for a verification level after the role', () => {
  const rule: AccessRule = { who: 'seller_owner', minLevel: 2 };
  const owner = (verificationLevel: 1 | 2 | 3): Caller => ({
    signedIn: true,
    account: { ...OWNER, verificationLevel },
  });
  expect(accessDenial(rule, owner(1))).toBe('verification_required');
  expect(accessDenial(rule, owner(2))).toBeUndefined();
  expect(accessDenial(rule, owner(3))).toBeUndefined();
  expect(accessDenial(rule, CALLERS.user)).toBe('forbidden');
});
