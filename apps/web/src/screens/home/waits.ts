import type { Offer, Sale, Waiting } from '../../api/schema.ts';
import { endOf } from '../deals/turns.ts';

export type Conversation = Waiting['threads'][number];

/**
 * What waits for somebody, and what they can do about it.
 *
 * counter: a seller, or the owner of a collection, asks for another price. hold: a card at a booth is on hold for them.
 * shown: the same from a collection, and the two arrange the rest. offer: somebody offers for a card of their own collection.
 * done: they have agreed on one of these, and it is theirs to say that it is over. pay: a payment has not worked. send_back:
 * a purchase that goes back. stuck: it began online, and nobody can pay online any more.
 */
export type Wait =
  | {
      kind: 'counter' | 'hold' | 'shown' | 'offer' | 'done' | 'pay' | 'stuck';
      id: string;
      ends: string | null;
      offer: Offer;
    }
  | { kind: 'message'; id: string; ends: null; thread: Conversation }
  | { kind: 'send_back'; id: string; ends: string | null; sale: Sale };

function kindOf(offer: Offer, payments: boolean) {
  const { you, status, channel, inCollection, sale } = offer;
  if (sale !== null) return 'pay';
  if (status === 'open' && channel === 'online' && !payments) return 'stuck';
  if (status === 'open') return you === 'buyer' ? 'counter' : 'offer';
  if (you === 'seller') return 'done';
  return inCollection ? 'shown' : 'hold';
}

const DAY_MS = 86_400_000;

/** All of it, by its end. A message has none, and comes after what ends within a day. */
export function listWaits(
  { offers, sales, threads }: Pick<Waiting, 'offers' | 'sales' | 'threads'>,
  now: number,
  payments: boolean,
): Wait[] {
  const ending = [
    ...offers.map((offer): Wait => {
      const kind = kindOf(offer, payments);
      return { kind, id: offer.id, ends: endOf({ offer }), offer };
    }),
    ...sales.map((sale): Wait => ({ kind: 'send_back', id: sale.id, ends: sale.dueAt, sale })),
  ];
  const timeOf = ({ ends }: Wait) => (ends === null ? Infinity : Date.parse(ends));
  const isSoon = (wait: Wait) => timeOf(wait) <= now + DAY_MS;
  ending.sort((a, b) => Math.sign(timeOf(a) - timeOf(b)) || 0);
  return [
    ...ending.filter(isSoon),
    ...threads.map((thread): Wait => ({ kind: 'message', id: thread.id, ends: null, thread })),
    ...ending.filter((wait) => !isSoon(wait)),
  ];
}

/** Whether an offer or a hold at a booth runs: then the other side can answer at any moment. */
export const isRunning = ({ offers, theirs }: Pick<Waiting, 'offers' | 'theirs'>): boolean =>
  [...offers, ...theirs.offers].some(
    ({ channel, inCollection }) => channel === 'booth' && !inCollection,
  );

const answers = (count: number) => `Waiting on ${count} ${count === 1 ? 'answer' : 'answers'}`;

/**
 * The line below what is in view: "2 more, and your 2 offers", or "Waiting on 1 answer" when all of it is there. `more`: what
 * waits and is not in view. `own`: the open offers of this person. Undefined when there is nothing to say.
 */
export function restText(more: number, own: number): string | undefined {
  if (more <= 0) return own > 0 ? answers(own) : undefined;
  if (own === 0) return `${more} more`;
  return `${more} more, and ${own === 1 ? 'your offer' : `your ${own} offers`}`;
}

/** The API names an offer in one text: "2023 Donruss Optic Bryce Young Pink #311, PSA 10". This is the part with the name. */
export const shortTitle = (title: string): string =>
  title.replace(/^\d{4}(?:-\d{2,4})? /, '').replace(/ ?(?:#\S+.*|, [A-Z]{3}(?: [\w.]+)?)$/, '') ||
  title;

export const numberIn = (title: string): string | undefined => /#[^\s,]+/.exec(title)?.[0];
