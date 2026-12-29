import { expect, test } from 'vitest';

import type { Message, Offer, Sale } from '../src/api/schema.ts';
import { joinMessages } from '../src/screens/deals/join-messages.ts';
import { endOf, sortDeals } from '../src/screens/deals/turns.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 0, 3, 20, minute)).toISOString();
// Only what the order looks at.
const offer = (id: string, change: Partial<Offer>) =>
  ({
    id,
    you: 'buyer',
    channel: 'booth',
    status: 'open',
    isYourTurn: false,
    expiresAt: at(30),
    hold: null,
    sale: null,
    ...change,
  }) as Offer;
const sale = (id: string, change: Partial<Sale>) =>
  ({ id, you: 'seller', isYourTurn: false, dueAt: at(50), ...change }) as Sale;
const hold = (minute: number | null) => ({
  id: 'h',
  isActive: true,
  expiresAt: minute === null ? null : at(minute),
  endedBecause: null,
});

test('what waits for me comes first, and of that what ends first', () => {
  const failed = {
    id: 's',
    state: 'reserved',
    paymentState: 'failed',
    payBy: at(20),
    problem: 'declined',
  } as const;
  const { yours, theirs } = sortDeals(
    [
      offer('asked', { isYourTurn: true, expiresAt: at(25) }),
      offer('waits', {}),
      offer('go-and-pay', { status: 'accepted', hold: hold(5) }),
      offer('refused-card', {
        status: 'accepted',
        channel: 'online',
        hold: hold(null),
        sale: failed,
      }),
      offer('they-come', { you: 'seller', status: 'accepted', hold: hold(3) }),
    ],
    [sale('on-its-way', {}), sale('send-it', { isYourTurn: true, dueAt: at(40) })],
  );
  const ids = (rows: typeof yours) => rows.map((row) => ('offer' in row ? row.offer : row.sale).id);
  expect(ids(yours)).toEqual(['go-and-pay', 'refused-card', 'asked', 'send-it']);
  expect(ids(theirs)).toEqual(['waits', 'they-come', 'on-its-way']); // as the API sends them
});

test('a card that is only shown waits for both as long as it is held, because the two arrange the rest', () => {
  const held = { status: 'accepted', inCollection: true, hold: hold(5) } as const;
  const over = { ...held, hold: { ...hold(5), isActive: false } };
  const { yours, theirs } = sortDeals(
    [
      offer('answer', { isYourTurn: true, expiresAt: at(4) }),
      offer('mine', held),
      offer('theirs', { ...held, you: 'seller', hold: hold(3) }),
      offer('done', { ...over, you: 'seller' }),
    ],
    [],
  );
  const ids = (rows: typeof yours) => rows.map((row) => ('offer' in row ? row.offer.id : ''));
  expect(ids(yours)).toEqual(['theirs', 'answer', 'mine']);
  expect(ids(theirs)).toEqual(['done']);
});

test('a payment on its way waits for nobody', () => {
  const paying = {
    id: 's',
    state: 'reserved',
    paymentState: 'processing',
    payBy: at(20),
    problem: null,
  } as const;
  const bought = offer('o', {
    status: 'accepted',
    channel: 'online',
    hold: hold(null),
    sale: paying,
  });
  expect(sortDeals([bought], []).yours).toEqual([]);
});

test('what is over does not count down, also when its time is not over yet', () => {
  const end = (change: Partial<Offer>) => endOf({ offer: offer('o', change) });
  const over = (endedBecause: 'sold' | 'sold_to_other' | 'expired') => ({
    status: 'accepted' as const,
    hold: { ...hold(5), isActive: false, endedBecause },
  });
  expect(end({ status: 'accepted', hold: hold(5) })).toBe(at(5));
  expect(end({ ...over('sold'), inCollection: true })).toBeNull(); // handed over
  expect(end(over('sold_to_other'))).toBeNull();
  expect(end(over('expired'))).toBeNull();
  expect(end({ status: 'open' })).toBe(at(30));
  expect(end({ status: 'declined' })).toBeNull();
});

const message = (number: number, body = `${number}`) =>
  ({ id: `m${number}`, number, from: 'buyer', writtenBy: null, body, sentAt: at(1) }) as Message;
const numbers = (messages: readonly Message[]) => messages.map(({ number }) => number);

test('messages join in their order, each once, wherever they come from', () => {
  const known = [message(5), message(6)];
  expect(numbers(joinMessages(known, [message(7), message(8)]))).toEqual([5, 6, 7, 8]);
  expect(numbers(joinMessages(known, [message(3), message(4)]))).toEqual([3, 4, 5, 6]);
  // An own message comes with its answer, and once more with the next look.
  expect(numbers(joinMessages(known, [message(6), message(7)]))).toEqual([5, 6, 7]);
  expect(numbers(joinMessages([], [message(1)]))).toEqual([1]);
  expect(joinMessages(known, [])).toBe(known); // nothing new, so nothing is drawn again
});

test('nothing is missing in between', () => {
  // An own message is number 9, and nobody has loaded 7 and 8 yet. The next look has to bring them.
  const { length } = joinMessages([message(5), message(6)], [message(9)]);
  expect(length).toBe(2);
});
