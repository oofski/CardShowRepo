/** Trading card games are out of scope (PRD section 8). */
export const SPORTS = [
  'baseball',
  'basketball',
  'football',
  'hockey',
  'soccer',
  'golf',
  'tennis',
  'boxing',
  'mma',
  'wrestling',
  'racing',
  'cricket',
  'multi_sport',
  'other',
] as const;
export type Sport = (typeof SPORTS)[number];

export interface CardIdentity {
  sport: Sport;
  brand: string;
  /** As cleanYear() writes it. */
  year: string;
  setName: string;
  /** Empty = the base set. */
  insertName: string;
  /** As cleanCardNumber() writes it. Empty = the card has none. */
  cardNumber: string;
  variation: string;
  parallel: string;
  player: string;
}

export const DASHES = /[\u2010-\u2015\u2212]/g;
const LETTERS: Record<string, string> = {
  ø: 'o',
  ł: 'l',
  đ: 'd',
  ð: 'd',
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ı: 'i',
};

/** Small letters without accents: Dončić is doncic. */
export function plainLetters(text: string): string {
  return text
    .replaceAll(/[™®©]/g, '') // before NFKD, which turns ™ into the letters TM
    .toLowerCase()
    .normalize('NFKD')
    .replaceAll(/[\u0300-\u036f]/g, '') // Latin accents only: Japanese ones change the letter
    .replaceAll(/[øłđðßæœı]/g, (letter) => LETTERS[letter] ?? letter);
}

/**
 * Two names that differ only in spelling give the same text: capitals, accents, spaces, punctuation and
 * a few plurals. Only for comparing. Words that tell two parallels apart, such as Wave, always count.
 */
export function compareKey(name: string): string {
  return plainLetters(name)
    .replaceAll('&', ' ')
    .replaceAll(/\band\b/g, ' ')
    .replaceAll(/\b(\w*fractor|prizm|foil|parallel|variation|autograph|relic|plate)s\b/g, '$1')
    .replaceAll(/[^\p{L}\p{N}\p{M}]/gu, '');
}

/** 2024, or a season: 2023-24. Reads 2023/24 and 2023-2024 too. undefined = not a year. */
export function cleanYear(text: string): string | undefined {
  const match = /^(\d{4})(?:\s*[-/]\s*(\d{4}|\d{2}))?$/.exec(text.replaceAll(DASHES, '-').trim());
  const [, first, last] = match ?? [];
  const start = Number(first);
  if (first === undefined || start < 1860 || start > 2100) return undefined;
  if (last === undefined) return first;
  // The last two digits are enough to know the end, because it follows within a few years.
  const span = (Number(last.slice(-2)) - (start % 100) + 100) % 100;
  const isWhole = last.length === 2 || Number(last) === start + span;
  return span >= 1 && span <= 5 && isWhole ? `${first}-${last.slice(-2)}` : undefined;
}

/** As printed, without the # sign. Empty = the card has no number. */
export function cleanCardNumber(text: string): string {
  const number = text
    .replaceAll(DASHES, '-')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^(?:#|№|no\.\s*)\s*/i, '');
  return /^(?:nno|n\/a|none|-)$/i.test(number) ? '' : number;
}

/** BCP-12, bcp 12 and BCP12 are one number. 89B-21 and 89B2-1 are two, and so are 1-11 and 111. */
export function cardNumberKey(cardNumber: string): string {
  return cardNumber
    .toUpperCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .replaceAll(/^-|-$/g, '')
    .replaceAll(/(?<=\p{L})-|-(?=\p{L})/gu, '');
}

/**
 * One text for each different card. The sport and the insert are part of it: 2026 Topps #AK-1 is a
 * basketball and a football card, and one number can appear in several inserts of a set.
 *
 * Only the first year counts, because PSA writes 2018 for the season 2018-19. The player only counts
 * for a card without a number. When a number exists with another player, ask the person (isSamePlayer).
 *
 * A change here needs a migration that writes every key again.
 */
export function cardIdentityKey(card: CardIdentity): string {
  const orBase = (name: string) => compareKey(name).replace(/^base(?:sets?|cards?)?$/, '');
  return [
    card.sport,
    card.year.slice(0, 4),
    compareKey(card.brand),
    compareKey(card.setName),
    orBase(card.insertName),
    card.cardNumber === '' ? `nno:${compareKey(card.player)}` : cardNumberKey(card.cardNumber),
    orBase(card.variation),
    orBase(card.parallel),
  ].join('|');
}

/** "Ohtani, Shohei" is Shohei Ohtani. "Griffey, Jr." is not: father and son both have cards. */
export function isSamePlayer(a: { player: string }, b: { player: string }): boolean {
  const key = ({ player }: { player: string }) =>
    compareKey(player.replace(/^([^,]+),(?!\s*(?:jr|sr|i{2,3}|iv)\b)([^,]+)$/i, '$2 $1'));
  // Written as it is, "Mike Trout, Shohei Ohtani" is a card with two players.
  return key(a) === key(b) || compareKey(a.player) === compareKey(b.player);
}

/**
 * The name of a set without the year and the brand, which many lists repeat: "2020 Panini Prizm" by
 * Panini is Prizm. The last word stays, because some sets are only called Topps.
 */
export function cleanSetName(setName: string, year: string, brand: string): string {
  const text = setName.replaceAll(DASHES, '-').trim();
  const withoutYear = text.replace(
    /^(\d{4}(?:\s*[-/]\s*\d{2,4})?)(?:\s+-)?\s+(?=\S)/,
    (found, inName: string) => (cleanYear(inName)?.slice(0, 4) === year.slice(0, 4) ? '' : found),
  );
  const words = withoutYear.split(/\s+/);
  // The brand can have another number of words here: Upper Deck and Upperdeck.
  for (let count = 1; count < words.length; count += 1) {
    if (compareKey(words.slice(0, count).join(' ')) === compareKey(brand)) {
      return words.slice(count).join(' ');
    }
  }
  return words.join(' ');
}

/** "CODE#CMP071029" gives CMP071029. Only Topps prints it. A hint for variations, never a key (CAT-4). */
export function cleanMakerCode(text: string): string | undefined {
  const digits = /CMP\s*(\d{6})(?!\d)/i.exec(text)?.[1];
  return digits === undefined ? undefined : `CMP${digits}`;
}

/** The number on one copy: 12/99, or /99 when only the run is known. undefined = not a serial number. */
export function cleanSerial(text: string): string | undefined {
  const serial = text
    .replaceAll(DASHES, '-')
    .trim()
    .replace(/^one of one$/i, '1/1')
    .replace(/^#\s*(?=[\d/-])/, '')
    .replaceAll(/,(?=\d{3}\b)/g, '');
  const match = /^(-?\d{1,6})?\s*(?:\/|of)\s*(\d{1,6})$/i.exec(serial);
  if (match === null) return undefined;
  const run = Number(match[2]);
  if (match[1] === undefined) return run > 0 ? `/${run}` : undefined;
  const number = Number(match[1]);
  // Topps numbers its FrozenFractors from -5/0 to -1/0.
  const isValid = run === 0 ? number >= -5 && number <= -1 : number >= 1 && number <= run;
  return isValid ? `${number}/${run}` : undefined;
}
