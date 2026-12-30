import type { Grader } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import { choose } from '../../parts/ask.tsx';
import { readUnsaved, writeUnsaved } from '../../unsaved.ts';
import type { Fields, Which } from './item-draft.ts';
import type { Begun } from './use-which.ts';

/** What somebody has typed on the page for a new card and not saved. */
export interface NewCardLeft<Picture = unknown> {
  isBox: boolean;
  card: Begun | undefined;
  box: Begun | undefined;
  typed: Partial<Fields>;
  pictures: Partial<Record<'front' | 'back', Picture>>;
  /** They come from the page of this card, and have typed nothing yet. */
  isChosen?: boolean;
}

export const newCardForm = (sellerId: string): string => `new card ${sellerId}`;

type Market = Answer<'GET /v1/cards/{cardId}/market'>;
type About =
  | { card: NonNullable<Market['card']>; slab: { grader: Grader; grade: string } | null }
  | { box: { id: string; name: string } };

/**
 * The page for a new card begins with this one, for "List yours" on the page of a card. What somebody has begun there before
 * and not saved does not go without a question. false: they have closed that, so nothing happens.
 */
export async function beginCard(sellerId: string, about: About): Promise<boolean> {
  const form = newCardForm(sellerId);
  const before = readUnsaved<NewCardLeft>(form);
  if (before !== undefined && !before.isChosen) {
    const said = await choose({
      title: 'You have begun another card',
      text: 'It is not saved yet.',
      options: [
        { value: 'that', label: 'Go on with that one' },
        { value: 'this', label: 'Start with this one' },
      ],
    });
    if (said !== 'this') return said === 'that';
  }
  const isBox = 'box' in about;
  const picked: Which = isBox
    ? { sealedProductId: about.box.id, name: about.box.name }
    : { cardId: about.card.id, card: { ...about.card, makerCode: null, source: '' } };
  const begun: Begun = { opened: 'shown', picked, card: undefined, box: undefined };
  const left: NewCardLeft = {
    isBox,
    card: isBox ? undefined : begun,
    box: isBox ? begun : undefined,
    typed: isBox || about.slab === null ? {} : about.slab,
    pictures: {},
    isChosen: true,
  };
  writeUnsaved(form, left);
  return true;
}
