import { useState } from 'react';

import type { ApiError } from '../../api/call.ts';
import type { Item } from '../../offline/copy.ts';
import { type CardDraft, EMPTY_CARD, toCard } from '../../parts/CardFields.tsx';
import { type BoxDraft, EMPTY_BOX, toBox } from '../stock/BoxFields.tsx';
import type { Which } from './item-draft.ts';

type Mode = 'shown' | 'search' | 'card' | 'box';
type Product = Pick<Item, 'card' | 'sealedProduct'>;

/** What somebody has done about it so far. */
export interface Begun {
  opened: Mode | undefined;
  picked: Which | undefined;
  card: CardDraft | undefined;
  box: BoxDraft | undefined;
}

export interface WhichState {
  /** shown: its name. search: the catalog. card and box: the fields to type it in. */
  mode: Mode;
  /** What somebody has chosen or typed. Undefined while something is missing, and when nothing has changed. */
  which: Which | undefined;
  /** It cannot be saved yet. */
  isMissing: boolean;
  /** It has a name already, and reset() goes back to it. */
  isKnown: boolean;
  card: CardDraft;
  box: BoxDraft;
  onCard: (card: CardDraft) => void;
  onBox: (box: BoxDraft) => void;
  open: (mode: Mode) => void;
  choose: (which: Which) => void;
  /** As it was before. */
  reset: () => void;
  /** Undefined as long as nothing is chosen or typed. */
  begun: Begun | undefined;
}

/** What was typed before, for somebody who only corrects a mistake. */
const filled = <T extends object>(empty: T, known: object | null): T => ({
  ...empty,
  ...Object.fromEntries(
    Object.entries(known ?? {}).filter(([name, value]) => name in empty && value !== null),
  ),
});

/**
 * Says which card or box it is. `product`: what the API has. `first`: for something new. `onBegin`: somebody changes it
 * from now on. `left`: what they had done before they left the page.
 */
export function useWhich(
  product: Product | undefined,
  first: Mode,
  onBegin: () => void = () => {},
  left?: Begun,
): WhichState {
  const isKnown = Boolean(product?.card ?? product?.sealedProduct);
  const [opened, setOpened] = useState(left?.opened);
  const mode = opened ?? (isKnown ? 'shown' : first);
  const [picked, setPicked] = useState(left?.picked);
  const [typedCard, setCard] = useState(left?.card);
  const [typedBox, setBox] = useState(left?.box);
  const card = typedCard ?? filled(EMPTY_CARD, product?.card ?? null);
  const box = typedBox ?? filled(EMPTY_BOX, product?.sealedProduct ?? null);

  let which: Which | undefined;
  if (mode === 'card') {
    const typed = toCard(card);
    which = typed && { card: typed };
  } else if (mode === 'box') {
    const sealedProduct = toBox(box, product?.sealedProduct?.upc ?? undefined);
    which = sealedProduct && { sealedProduct };
  } else if (mode === 'shown') which = picked;
  const isBegun = [picked, typedCard, typedBox].some((one) => one !== undefined);
  return {
    mode,
    which,
    isMissing: which === undefined && (mode === 'card' || mode === 'box'),
    isKnown,
    card,
    box,
    onCard: (next) => {
      onBegin();
      setCard(next);
    },
    onBox: (next) => {
      onBegin();
      setBox(next);
    },
    open: setOpened,
    choose: (next) => {
      onBegin();
      setPicked(next);
      setOpened('shown');
    },
    reset: () => {
      setPicked(undefined);
      setOpened(undefined);
      setCard(undefined);
      setBox(undefined);
    },
    begun: isBegun ? { opened, picked, card: typedCard, box: typedBox } : undefined,
  };
}

/** The catalog has something else under this number, and the API asks whether it is that one. */
export function conflictOf(
  error: ApiError | undefined,
  { card, box, mode }: WhichState,
): { known: string; which: Which } | undefined {
  if (error?.code !== 'catalog_conflict') return undefined;
  const { details = [] } = error;
  const known = details.find((one) => one.known !== undefined)?.known;
  const idAt = (path: string) => details.find((one) => one.path === path)?.issue;
  const [cardId, sealedProductId] = [idAt('/cardId'), idAt('/sealedProductId')];
  if (known === undefined) return undefined;
  if (mode === 'box' && sealedProductId) {
    return { known, which: { sealedProductId, name: known || box.name } };
  }
  const typed = toCard(card);
  if (cardId === undefined || typed === undefined) return undefined;
  // `known` is the player. All else is what they have typed, or it would be another card.
  return { known, which: { cardId, card: { ...typed, player: known } } };
}
