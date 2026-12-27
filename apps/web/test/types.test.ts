import { expect, test } from 'vitest';

import type { Call } from '../src/api/call.ts';
import type { Asked } from '../src/api/use-answer.ts';
import type { Send } from '../src/api/use-send.ts';

// `npm run typecheck` is the test here: each of these lines has to be a mistake.
export function mistakes(
  call: Call,
  offer: Send<'POST /v1/items/{itemId}/offers'>,
  name: Send<'PATCH /v1/me'>,
  me: Asked<Awaited<ReturnType<typeof readMe>>>,
) {
  const path = { itemId: 'i' };
  const all: unknown[] = [
    // @ts-expect-error -- there is no such route
    call('GET /v1/nothing'),
    // @ts-expect-error -- it needs an item
    call('GET /v1/items/{itemId}'),
    // @ts-expect-error -- there is no such order
    call('GET /v1/listings', { query: { sort: 'cheapest' } }),
    // @ts-expect-error -- without a clientId a lost answer would make a second offer
    offer.send({ path, body: { amountCents: 100, channel: 'booth' } }),
    // @ts-expect-error -- cents are a number
    offer.send({ path, body: { clientId: 'c', amountCents: '100', channel: 'booth' } }),
    offer.send({ path, body: { clientId: 'c', amountCents: 100, channel: 'booth' } }),
    name.send({ body: { displayName: 'Sam' } }),
    // @ts-expect-error -- it is called handle
    me.data?.nickname,
  ];
  return all;
}
const readMe = (call: Call) => call('GET /v1/me');

test('is only read by the type check', () => {
  expect(mistakes).toBeTypeOf('function');
});
