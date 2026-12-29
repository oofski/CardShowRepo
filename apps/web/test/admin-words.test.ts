import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { DisputeCase } from '../src/api/schema.ts';
import { effectOf, REASON_NAMES } from '../src/screens/admin/words.ts';

// Only what the sentences look at.
const about = (reason: DisputeCase['reason'], ...directions: ('to_buyer' | 'to_seller')[]) =>
  ({
    reason,
    sale: { chargedCents: 38_500 },
    shipments: directions.map((direction) => ({ direction })),
  }) as DisputeCase;

test('an admin reads before a refund who has the card then', () => {
  expect(effectOf('refund', about('damaged', 'to_buyer'))).toBe(
    '$385. The buyer gets all the money back and keeps the card. This is final.',
  );
  expect(effectOf('refund', about('not_received', 'to_buyer'))).toBe(
    '$385. The buyer gets all the money back. This is final.',
  );
  expect(effectOf('refund', about('fake', 'to_buyer', 'to_seller'))).toBe(
    '$385. The buyer gets all the money back. The card was sent back to the seller. This is final.',
  );
});

test('an admin does not read that the seller gets all of it', () => {
  expect(effectOf('complete', about('damaged', 'to_buyer'))).toBe(
    'The buyer paid $385. The seller gets it, less the fees. This is final.',
  );
});

test('an admin finds the words of our own two checks in the guide', () => {
  const guide = readFileSync(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
  const missing = (['same_cert', 'photo_of_other'] as const)
    .map((reason) => `**"${REASON_NAMES[reason]}"** (\`${reason}\`)`)
    .filter((words) => !guide.includes(words));
  expect(missing).toEqual([]);
});
