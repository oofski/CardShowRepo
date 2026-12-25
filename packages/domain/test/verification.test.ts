import { describe, expect, it } from 'vitest';

import { type VerificationFacts, verificationLevel } from '../src/index.ts';

const NEW: VerificationFacts = {
  emailConfirmed: false,
  phoneConfirmed: false,
  payoutsEnabled: false,
  trustedByAdmin: false,
  completedSales: 0,
};
const LEVEL_1 = { ...NEW, emailConfirmed: true, phoneConfirmed: true };
const LEVEL_2 = { ...LEVEL_1, payoutsEnabled: true };
const OFF = { completedSales: null };

describe('verification level (TRUST-2)', () => {
  it.each([
    ['nothing confirmed', NEW, 0],
    ['only the email', { ...NEW, emailConfirmed: true }, 0],
    ['only the phone', { ...NEW, phoneConfirmed: true }, 0],
    ['email and phone', LEVEL_1, 1],
    ['also ID and payout account', LEVEL_2, 2],
    ['also trusted by an admin', { ...LEVEL_2, trustedByAdmin: true }, 3],
  ] as const)('%s', (_name, facts, level) => {
    expect(verificationLevel(facts, OFF)).toBe(level);
  });

  it('never skips a level', () => {
    expect(verificationLevel({ ...NEW, payoutsEnabled: true, trustedByAdmin: true }, OFF)).toBe(0);
    expect(verificationLevel({ ...LEVEL_1, trustedByAdmin: true }, OFF)).toBe(1);
  });

  it('earns level 3 from completed sales only when the setting is on', () => {
    const facts = { ...LEVEL_2, completedSales: 25 };
    expect(verificationLevel(facts, OFF)).toBe(2);
    expect(verificationLevel(facts, { completedSales: 26 })).toBe(2);
    expect(verificationLevel(facts, { completedSales: 25 })).toBe(3);
  });
});
