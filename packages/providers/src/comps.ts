import type { CardIdentity, Slab } from '@app/domain';

/**
 * Another site with prices of past sales. We only build a link that a person opens themselves: we take nothing
 * from the site and show nothing of it (COMP-2, Q14). A licensed source can get a function of its own here.
 */
export interface CompsProvider {
  id: 'ebay' | 'fanatics_collect';
  name: string;
  linkFor: (wanted: { card: CardIdentity; slab: Slab | null }) => {
    url: string;
    /** false = the link opens the site, and the person has to type the words there. */
    hasSearch: boolean;
  };
}

/**
 * What a person would type there to find sales of this card. Without the signs that a search takes for a
 * command: a minus before a word would leave out what has it.
 */
export function compsWords({ card, slab }: Parameters<CompsProvider['linkFor']>[0]): string {
  const { year, brand, setName, insertName, player, cardNumber, variation, parallel } = card;
  const names = [year, brand, setName, insertName, player, cardNumber, variation, parallel];
  const words = [...names, slab?.grader, slab?.grade]
    .join(' ')
    .replaceAll(/["“”„«»()[\]{}<>,*+@]/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^['‘’\-\u2010-\u2015\u2212]+/, ''))
    .filter((word) => word !== '');
  // Topps by Topps is one word. A number stays, because it can mean two things: card 10 in a PSA 10.
  const isFirst = (word: string, index: number) =>
    words.findIndex((other) => other.toLowerCase() === word.toLowerCase()) === index;
  return words.filter((word, index) => /\d/.test(word) || isFirst(word, index)).join(' ');
}
