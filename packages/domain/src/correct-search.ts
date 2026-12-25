import { readWord, type Search } from './read-search.ts';

/** Each is compared with every word there is, and nothing else runs meanwhile. */
const MOST_CORRECTED = 4;

/**
 * Corrects typing mistakes and shortened names, but only in words that nobody has: Jokić and Jović are both
 * real. A word that was corrected has correctedTo, and the page has to say so: "Nothing for otani. Showing ohtani".
 *
 * @param words All words of the listings that everyone can see, or at least those that are like the words of
 * the search. With the words of a private item, a correction would tell that someone has it (LIST-2).
 */
export function correctSearch(search: Search, words: readonly string[]): Search {
  let corrected = 0;
  const needs = search.needs.map((need) => {
    const { anyOf, word, start } = need;
    if (word === undefined || words.includes(word)) return need;
    if (start !== undefined && words.some((one) => one.startsWith(start))) return need;
    if (corrected === MOST_CORRECTED) return need;
    corrected += 1;
    const close = longerWords(word, words) ?? closeWords(word, words);
    if (close.length === 0) return need;
    // As if someone had typed them: rookie asks for a field.
    const meant = close.flatMap((one) => readWord(one, false) ?? []);
    const later = meant.flatMap((one) => one.later ?? []);
    return {
      anyOf: [...anyOf.filter((text) => text !== word), ...meant.flatMap((one) => one.anyOf)],
      ...(later.length > 0 && { later }),
      word,
      correctedTo: close,
    };
  });
  return { ...search, needs };
}

/** Steph for Stephen. undefined = there are none, or so many that the page could not say what it shows. */
function longerWords(word: string, words: readonly string[]): string[] | undefined {
  if (word.length < 3 || !LETTERS.test(word)) return undefined;
  const longer = words.filter((one) => one.startsWith(word) && LETTERS.test(one));
  return longer.length > 0 && longer.length <= MOST_LONGER ? longer : undefined;
}
const MOST_LONGER = 10;

/**
 * The words that someone can have meant: one mistake from 5 letters on, two from 8 on, and only the nearest
 * words. Never a number, because a wrong grade or year looks like a right one.
 */
export function closeWords(word: string, words: readonly string[]): string[] {
  const most = word.length < 5 || !LETTERS.test(word) ? 0 : word.length < 8 ? 1 : 2;
  for (let mistakes = 1; mistakes <= most; mistakes += 1) {
    const close = words.filter((one) => isWithin(mistakes, word, one) && LETTERS.test(one));
    if (close.length > 0) return close;
  }
  return [];
}

const LETTERS = /^[\p{L}\p{M}]+$/u;

/**
 * Compares two words from these places on. A letter too many, a missing one, a wrong one and two that are
 * swapped are one mistake each.
 */
function isWithin(mistakes: number, typed: string, meant: string, at = 0, other = 0): boolean {
  if (Math.abs(typed.length - at - (meant.length - other)) > mistakes) return false;
  while (at < typed.length && typed[at] === meant[other]) {
    at += 1;
    other += 1;
  }
  if (at === typed.length && other === meant.length) return true;
  if (mistakes === 0) return false;
  const isSwapped = typed[at] === meant[other + 1] && typed[at + 1] === meant[other];
  return (
    isWithin(mistakes - 1, typed, meant, at + 1, other + 1) ||
    isWithin(mistakes - 1, typed, meant, at + 1, other) ||
    isWithin(mistakes - 1, typed, meant, at, other + 1) ||
    (isSwapped && isWithin(mistakes - 1, typed, meant, at + 2, other + 2))
  );
}
