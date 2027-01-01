import type { BoxType, Sport } from '@app/domain';

export const SPORT_NAMES: Record<Sport, string> = {
  baseball: 'Baseball',
  basketball: 'Basketball',
  football: 'Football',
  hockey: 'Hockey',
  soccer: 'Soccer',
  golf: 'Golf',
  tennis: 'Tennis',
  boxing: 'Boxing',
  mma: 'MMA',
  wrestling: 'Wrestling',
  racing: 'Racing',
  cricket: 'Cricket',
  multi_sport: 'Several sports',
  other: 'Another sport',
};

export const BOX_NAMES: Record<BoxType, string> = {
  hobby_box: 'Hobby box',
  jumbo_box: 'Jumbo box',
  blaster: 'Blaster box',
  mega_box: 'Mega box',
  hanger: 'Hanger box',
  fat_pack: 'Fat pack',
  cello_pack: 'Cello pack',
  retail_box: 'Retail box',
  tin: 'Tin',
  pack: 'Pack',
  case: 'Case',
  factory_set: 'Factory set',
  other: 'Sealed product',
};

interface CardWords {
  player: string;
  year: string;
  brand: string;
  setName: string;
  insertName: string;
  cardNumber: string;
  variation: string;
  parallel: string;
}

/** A listing, an item, or only `{ card }`. */
export interface Nameable {
  card?: CardWords | null;
  sealedProduct?: { brand: string; name: string; year: string; boxType: BoxType } | null;
  slab?: { grader: string; grade?: string | null; certNumber?: string | null } | null;
  serial?: string | null;
}

export interface CardName {
  /** The player, or the name of the box. */
  line1: string;
  /** 2024-25 Panini Prizm #12 */
  line2: string;
  /** What decides the price: insert, variation, parallel and the number on the copy. Empty for a plain card. */
  line3: string;
  /** All of it, for a screen reader and a question. */
  spoken: string;
}

const join = (parts: (string | undefined)[], between: string) =>
  parts.filter((part) => part !== undefined && part !== '').join(between);

/** The one way in which the app writes the name of a card. */
export function cardName({ card, sealedProduct, slab, serial }: Nameable): CardName {
  let lines: Omit<CardName, 'spoken'>;
  if (card) {
    const { brand, setName, year, cardNumber } = card;
    lines = {
      line1: card.player,
      // Some sets are only called like their brand: 2024 Topps #181.
      line2: join(
        [year, brand, setName === brand ? '' : setName, cardNumber && `#${cardNumber}`],
        ' ',
      ),
      line3: join([card.insertName, card.variation, card.parallel, serial ?? ''], ' · '),
    };
  } else if (sealedProduct) {
    const { brand, name, year, boxType } = sealedProduct;
    const isTwice = name.toLowerCase().startsWith(brand.toLowerCase());
    lines = {
      line1: isTwice ? name : `${brand} ${name}`,
      line2: `${year} · ${BOX_NAMES[boxType]}`,
      line3: '',
    };
  } else {
    // A slab that was scanned and that nobody has named yet. Only its seller sees it.
    const line1 = slab ? join([slab.grader, slab.certNumber ?? ''], ' ') : 'No name yet';
    return { line1, line2: '', line3: '', spoken: line1 };
  }
  const { line1, line2, line3 } = lines;
  return { ...lines, spoken: join([line1, line2, line3, gradeText(slab)], ', ') };
}

/** What kind of copy it is, for a line of its own: PSA 10, Raw, or Sealed for a box. */
export const copyName = ({ sealedProduct, slab }: Nameable): string =>
  sealedProduct ? 'Sealed' : (gradeText(slab) ?? 'Raw');

/** 2023 Donruss Optic Preview Pink #311: what stands below the player on a page that is about one card. */
export function cardLine(what: Nameable): string {
  const { card } = what;
  if (!card) return cardName(what).line2;
  const { brand, setName, year, insertName, variation, parallel, cardNumber } = card;
  const set = setName === brand ? '' : setName;
  const number = cardNumber && `#${cardNumber}`;
  return join([year, brand, set, insertName, variation, parallel, number], ' ');
}

/** PSA 10. Undefined for a card without a slab. */
export const gradeText = (slab: Nameable['slab']): string | undefined =>
  slab ? join([slab.grader, slab.grade ?? ''], ' ') : undefined;

/** The same out of the one text that the API has for an offer or a sale: "2023 Donruss Optic Bryce Young #311, PSA 10". */
export const numberIn = (title: string): string | undefined =>
  (/#[^\s,]+/.exec(title) ?? /^\d{4}(?:-\d{2,4})?(?= )/.exec(title))?.[0];

/** What stands large where a photo is missing: the number of the card, or the year of its set. */
export function numberOf(what: Nameable | string): string | undefined {
  if (typeof what === 'string') return numberIn(what);
  const { card, sealedProduct } = what;
  if (card) return card.cardNumber ? `#${card.cardNumber}` : card.year;
  return sealedProduct?.year;
}
