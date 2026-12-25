import { type CardIdentity, cardNumberKey, compareKey, DASHES, plainLetters } from './cards.ts';
import type { BoxType } from './sealed.ts';
import type { Grader } from './slabs.ts';

// The words that a listing has. readSearch() makes the words of a search with the same functions, because
// only whole words are compared. What is not a name has its kind and a colon in front, which no name has:
//
//   y:2023    the year, or the first year of a season
//   n:us175   the number of the card
//   g:psa     the grader, and each word of the grade: g:10, g:pristine
//   s:12/99   the copy, and s:/99 the size of the run
//   is:auto   a fact: auto, rookie, raw, graded, numbered or sealed
//
// So PSA 10 and card number 10 stay apart. A kind has at most two letters, because the unfinished word "gra"
// finds everything that begins like that, and nobody who types Gray wants every grade.
//
// A certificate number, a barcode, a cost and a seller are never words. A search would tell what is private.
//
// The words of cards and boxes are stored. A change here needs a migration that writes them again.

/** null = nobody has said. */
export interface CardFacts {
  isAutograph: boolean | null;
  isRookie: boolean | null;
}

export interface SearchableBox {
  sport: CardIdentity['sport'];
  brand: string;
  year: string;
  name: string;
  boxType: BoxType;
}

/** What belongs to one copy of a card. */
export interface Copy {
  serial: string | null;
  grader: Grader | null;
  grade: string | null;
}

export const WORD = String.raw`[\p{L}\p{N}][\p{L}\p{N}\p{M}]*`;
const WORDS = new RegExp(WORD, 'gu');

/** They say nothing about a card. "lot" is one of them, because every item is sold alone. */
const FILLERS = new Set('and of the with for card lot lots trading sport sports'.split(' '));
// A fixed list, because without its last letter a name is another name.
const PLURAL =
  /^(\w*fractor|prizm|foil|parallel|variation|autograph|auto|signature|relic|patch|plate|print|booklet|rookie|rc|prospect|card|slab|box|pack|case|tin|blaster|hanger)(?:s|es)$/;

/**
 * A text as both sides of a search read it: small letters without accents, and of all signs only # / . and
 * -, which can belong to a number. O'Neal is oneal, C.J. and C J are cj, and X-Fractor is xfractor.
 */
export function foldText(text: string): string {
  // Phones put an invisible \ufe0f behind ™ and ®.
  return (
    plainLetters(text.replaceAll(/['’‘‛`´ʻʼ＇]|\ufe0f/g, ''))
      .toLowerCase() // again, because some signs only now became capitals
      .replaceAll(DASHES, '-')
      .replaceAll('&', ' and ')
      .replaceAll(/[^\p{L}\p{N}\p{M}#/.-]+/gu, ' ')
      .replaceAll(/(?<=[a-z])[ -]fractor/g, 'fractor')
      // The dots first, so that the U stays alone in "Bowman U C.J. Stroud".
      .replaceAll(/\b([a-z])\. ?(?=[a-z]\b)/g, '$1')
      .replaceAll(/\b([a-z]) (?=[a-z]\b)/g, '$1')
  );
}

/** One word for two that mean the same. undefined = the word says nothing. */
export function plainWord(word: string): string | undefined {
  if (word === 'junior') return 'jr';
  if (word === 'senior') return 'sr';
  const single = word.replace(PLURAL, '$1');
  return FILLERS.has(single) ? undefined : single;
}

/** The words of a folded text. */
export function plainWords(text: string): string[] {
  return (text.match(WORDS) ?? []).flatMap((word) => plainWord(word) ?? []);
}

/**
 * Gilgeous-Alexander also gives gilgeousalexander, because some people write it as one word. 50/50 Club also
 * gives 50/50, because a search reads that as a copy, and two single numbers would fit many other cards.
 */
function nameWords(name: string): string[] {
  const text = foldText(name);
  const pairs = text.match(/(?<!\d)\d*\/\d+/g) ?? [];
  return [...plainWords(text), ...plainWords(text.replaceAll('-', '')), ...pairs];
}

/** Only the first year of a season counts, as in cardIdentityKey(). */
export const yearWord = (year: string) => `y:${year.slice(0, 4)}`;

/** US-175, US 175 and us175 are one number, and 175 is another one. */
export const numberWord = (number: string) => `n:${cardNumberKey(foldText(number)).toLowerCase()}`;

/** CGC 9.5 Gem Mint gives g:cgc, g:9.5, g:gem and g:mint. */
export const slabWords = (grader: Grader, grade: string | null) =>
  [grader, ...(grade?.split(' ') ?? [])].map((word) => `g:${word.toLowerCase()}`);

/** Upper Deck also gives upperdeck. */
const joinedBrand = (brand: string) => compareKey(foldText(brand));

/** Stored with the card. Its facts are not in here, because someone can correct a card without naming them. */
export function cardWords(card: CardIdentity): string[] {
  const names = [card.brand, card.setName, card.insertName, card.variation, card.parallel];
  return unique([
    ...[card.sport, ...names, card.player].flatMap(nameWords),
    joinedBrand(card.brand),
    yearWord(card.year),
    card.cardNumber === '' ? '' : numberWord(card.cardNumber),
  ]);
}

/** app.card_words() in the database has the same rule. */
export const factWords = ({ isAutograph, isRookie }: CardFacts): string[] =>
  unique([isAutograph === true ? 'is:auto' : '', isRookie === true ? 'is:rookie' : '']);

export function boxWords(box: SearchableBox): string[] {
  // People say box to these too, although the type does not.
  const isBoxToo = ['blaster', 'hanger', 'tin'].includes(box.boxType);
  return unique([
    ...[box.sport, box.brand, box.name, box.boxType].flatMap(nameWords),
    isBoxToo ? 'box' : '',
    joinedBrand(box.brand),
    yearWord(box.year),
    'is:sealed',
  ]);
}

/**
 * Only for cards: a sealed box is neither raw nor graded. The rule is short, because a trigger in the
 * database has to give the same words:
 *
 * - Without a grader: is:raw.
 * - With one: is:graded, and g: before the grader and before each word of the grade, in small letters. BGS
 *   10 Black Label gives is:graded g:bgs g:10 g:black g:label.
 * - With a serial number: is:numbered, s: before all of it, and s: before the slash and what follows. 12/99
 *   gives is:numbered s:12/99 s:/99.
 */
export function copyWords({ serial, grader, grade }: Copy): string[] {
  return unique([
    ...(grader === null ? ['is:raw'] : ['is:graded', ...slabWords(grader, grade)]),
    ...(serial === null
      ? []
      : ['is:numbered', `s:${serial}`, `s:${serial.slice(serial.indexOf('/'))}`]),
  ]);
}

/**
 * How many words the insert, the variation and the parallel add to the name of a card. Of the listings that
 * fit a search equally well, the one with the fewest comes first: "gold refractor" gives Gold Refractor
 * before Gold Wave Refractor. All of them have the words that were asked for, so those need not be taken
 * off, and the number can be stored with the card.
 */
export function countExtraWords(card: CardIdentity): number {
  const wordsOf = (...names: string[]) => names.flatMap((name) => plainWords(foldText(name)));
  const known = new Set(['base', 'set', ...wordsOf(card.brand, card.setName, card.player)]);
  return new Set(wordsOf(card.insertName, card.variation, card.parallel)).difference(known).size;
}

/** Postgres refuses an empty word. */
const unique = (words: string[]) => [...new Set(words)].filter((word) => word !== '');
