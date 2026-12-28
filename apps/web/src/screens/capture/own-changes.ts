import { type Fields, fieldsOf, isSaved } from './item-draft.ts';

// What this page has sent about each card. The API only says that somebody was quicker, and that can be the same person:
// an answer got lost, or two of their changes were on their way at once.

type Change = Parameters<typeof isSaved>[0];
type Known = Parameters<typeof isSaved>[1] & { version: number };

export interface Sent {
  /** What somebody does later counts, in whatever order it arrives. */
  order: number;
  version: number;
  change: Change;
  /** lost: the app has given up without an answer. Then it can only have changed the version that it was sent for. */
  state: 'on its way' | 'lost' | 'over';
}
interface Ours {
  /** The versions that came out of it. Each change makes the next one. */
  made: Set<number>;
  /** All of it that the API has not refused. */
  sent: Sent[];
}
const cards = new Map<string, Ours>();
function oursOf(itemId: string): Ours {
  const ours = cards.get(itemId) ?? { made: new Set(), sent: [] };
  cards.set(itemId, ours);
  return ours;
}

let orders = 0;
/** `order`: it is an earlier one once more. */
export function noteSent(
  itemId: string,
  version: number,
  change: Change,
  order = (orders += 1),
): Sent {
  const one: Sent = { order, version, change, state: 'on its way' };
  oursOf(itemId).sent.push(one);
  return one;
}
export function noteMade(itemId: string, version: number): void {
  oursOf(itemId).made.add(version);
}
/** The API has said no, so nothing came out of it. */
export function noteRefused(itemId: string, sent: Sent): void {
  const ours = oursOf(itemId);
  sent.state = 'over';
  ours.sent = ours.sent.filter((one) => one !== sent);
}

/** Which card it is can be said in four ways, and all of them are about the same thing. */
type Part = keyof Fields | 'card';
const partsOf = (change: Change): Part[] =>
  Object.keys(change).flatMap((name): Part[] => {
    if (/^(card|sealedProduct)/.test(name)) return ['card'];
    if (name === 'slab') return ['grader', 'certNumber', 'grade'];
    return [name as Part]; // the others have the same name
  });

/** Whether nothing is different between the two but `parts`. */
function isElseSame(before: Known, after: Known, parts: ReadonlySet<Part>): boolean {
  const [old, now] = [fieldsOf(before), fieldsOf(after)];
  const idOf = (one: Known) => one.card?.id ?? one.sealedProduct?.id;
  return (
    before.saleState === after.saleState &&
    (parts.has('card') || idOf(before) === idOf(after)) &&
    (Object.keys(old) as (keyof Fields)[]).every(
      (name) => parts.has(name) || old[name] === now[name],
    )
  );
}
/** Whether the card is only newer than `from` because of what was sent from here. */
export function isAllOurs(itemId: string, from: Known, latest: Known): boolean {
  const { made, sent } = oursOf(itemId);
  const since = sent.filter(({ version }) => version >= from.version);
  for (let next = from.version + 1; next <= latest.version; next += 1) {
    if (made.has(next)) continue;
    if (next < latest.version) return false;
    // Without an answer the card itself has to show it, and nothing else. Or it was a colleague: a card can also have been
    // as this person wanted it before.
    const earlier = since.filter(({ version }) => version < next - 1);
    const isIt = since.some(
      (one) =>
        one.version === next - 1 &&
        isSaved(one.change, latest) &&
        isElseSame(
          from,
          latest,
          new Set([one, ...earlier].flatMap(({ change }) => partsOf(change))),
        ),
    );
    if (!isIt) return false;
    made.add(next);
  }
  return latest.version > from.version;
}

/** What nobody has changed again after this one. The rest must not come back. */
export function withoutLater(itemId: string, { order, change }: Sent): Change {
  const later = new Set(
    oursOf(itemId)
      .sent.filter((one) => one.order > order)
      .flatMap((one) => partsOf(one.change)),
  );
  return Object.fromEntries(
    Object.entries(change).filter(
      ([name]) => !partsOf({ [name]: null }).some((one) => later.has(one)),
    ),
  );
}

/** What can still change without anybody doing something. `version`: the last one that the page knows. */
export const partsOnTheWay = (itemId: string, version: number): ReadonlySet<Part> =>
  new Set(
    oursOf(itemId)
      .sent.filter(({ state, ...one }) =>
        state === 'lost' ? one.version >= version : state === 'on its way',
      )
      .flatMap((one) => partsOf(one.change)),
  );
