import { describe, expect, it } from 'vitest';

import {
  type Account,
  accessDenial,
  type AccessRule,
  type Caller,
  chooseMembership,
  ownedSellerId,
} from '../src/index.ts';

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
  ['seller_member', { ...NOBODY, owner: undefined, staff: undefined }],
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

it('lets a suspended person read why, and nothing else about the rule changes', () => {
  const rule: AccessRule = { who: 'account', evenSuspended: true };
  const allowed = Object.entries(CALLERS).filter(([, caller]) => !accessDenial(rule, caller));
  expect(allowed.map(([name]) => name)).toEqual([
    'user',
    'staff',
    'owner',
    'admin',
    'suspendedOwner',
    'suspendedAdmin',
  ]);
  expect(accessDenial(rule, CALLERS.anonymous)).toBe('sign_in_required');
});

describe('somebody who only keeps a collection', () => {
  const collector: Account = { ...USER, collector: { sellerId: 'collection' } };
  const denial = (rule: AccessRule, account = collector) =>
    accessDenial(rule, { signedIn: true, account });

  it('gets to their own cards, and to nothing else of a shop', () => {
    expect(denial({ who: 'seller_member', evenCollector: true })).toBeUndefined();
    expect(denial({ who: 'seller_member' })).toBe('forbidden');
    expect(denial({ who: 'seller_owner' })).toBe('forbidden');
    expect(denial({ who: 'seller_owner', evenCollector: true })).toBe('forbidden');
    expect(denial({ who: 'admin', evenCollector: true })).toBe('forbidden');
    expect(ownedSellerId(collector)).toBeUndefined();
  });

  it('has to have one, must not be suspended, and is asked for the same level', () => {
    const rule: AccessRule = { who: 'seller_member', evenCollector: true };
    expect(denial(rule, USER)).toBe('forbidden');
    expect(denial(rule, { ...collector, status: 'suspended' })).toBe('account_suspended');
    expect(denial({ ...rule, minLevel: 2 })).toBe('verification_required');
  });
});

describe('the seller that a request is for', () => {
  const own = { sellerId: 'own', role: 'owner' } as const;
  const job = { sellerId: 'job', role: 'staff' } as const;

  it('can be left out by someone who has only one', () => {
    expect(chooseMembership([job], undefined)).toBe(job);
  });

  it('must be named by someone who has several', () => {
    expect(chooseMembership([job, own], undefined)).toBe('seller_required');
    expect(chooseMembership([job, own], 'job')).toBe(job);
    expect(chooseMembership([job, own], 'own')).toBe(own);
  });

  it('must be one of their own', () => {
    expect(chooseMembership([job, own], 'other')).toBe('not_found');
    expect(chooseMembership([job], 'other')).toBe('not_found');
    expect(chooseMembership([], undefined)).toBe('not_found');
  });
});
