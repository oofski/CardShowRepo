import type { Answer } from '../../api/call.ts';
import { gradeText } from '../../text/card-name.ts';

// What the page of a collection says, for the app and for what the web server draws before it.

export type Collection = Answer<'GET /v1/collections/{handle}'>;
export type Collected = Collection['cards'][number];

/** Many shops are called "... Cards". */
export const collectionTitle = (displayName: string): string =>
  `${displayName}${/s$/i.test(displayName) ? "'" : "'s"} collection`;

/** For whoever works in a shop. The collection is always that of its owner. */
export const collectionOf = (isOwner: boolean): string =>
  isOwner ? 'your collection' : 'the collection of the owner';

export const collectionHref = (handle: string, cardId?: string): string =>
  `/collections/${handle}${cardId === undefined ? '' : `?card=${cardId}`}`;

/** The one question for it. The answer of the web server is for exactly this one. */
export const askFor = (handle: string) => ({ path: { handle } });

/** What there is to say about one card besides its name. */
export const factsOf = ({ card, slab, serial }: Collected): [string, string][] =>
  [
    ['Grade', card ? (gradeText(slab) ?? 'Not graded') : ''],
    ['Serial number', serial ?? ''],
    ['Rookie card', card?.isRookie ? 'Yes' : ''],
    ['Autograph', card?.isAutograph ? 'Yes' : ''],
  ].filter((fact): fact is [string, string] => fact[1] !== '');
