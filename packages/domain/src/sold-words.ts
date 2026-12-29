import type { CardIdentity } from './cards.ts';
import type { Slab } from './slabs.ts';

// Other sites with prices of past sales. We only build a link that a person opens themselves: we take nothing from these
// sites and show nothing of them (COMP-2, Q14).

/**
 * Without the signs that a search takes for a command: a minus before a word would leave out what has it. Topps by Topps
 * is one word. A number stays, because it can mean two things: card 10 in a PSA 10.
 */
function clean(text: string): string {
  const words = text
    .replaceAll(/["“”„«»()[\]{}<>,*+@]/g, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^['‘’\-\u2010-\u2015\u2212]+/, ''))
    .filter((word) => word !== '');
  const isFirst = (word: string, index: number) =>
    words.findIndex((other) => other.toLowerCase() === word.toLowerCase()) === index;
  return words.filter((word, index) => /\d/.test(word) || isFirst(word, index)).join(' ');
}

/** What a person would type there to find sales of this card. */
export function compsWords({ card, slab }: { card: CardIdentity; slab: Slab | null }): string {
  const { year, brand, setName, insertName, player, cardNumber, variation, parallel } = card;
  const names = [year, brand, setName, insertName, player, cardNumber, variation, parallel];
  return clean([...names, slab?.grader, slab?.grade].join(' '));
}

/** The same for a card that we do not have, from what somebody has typed. Empty while there is no word in it. */
export function typedCompsWords(typed: string, { grader, grade }: Slab): string {
  const words = clean(typed);
  return words === '' ? '' : clean(`${words} ${grader} ${grade}`);
}

interface SoldSite {
  /** As the setting businessConfig.comps.sites names it. */
  id: 'ebay' | 'fanatics_collect';
  name: string;
  linkFor: (words: string) => {
    url: string;
    /** false = the link opens the site, and the person has to type the words there. */
    hasSearch: boolean;
  };
}

/** What was sold there lately. People may have to sign in there before they see it. */
export const ebaySold = {
  id: 'ebay',
  name: 'eBay',
  linkFor(words) {
    const url = new URL('https://www.ebay.com/sch/i.html');
    url.search = new URLSearchParams({ _nkw: words, LH_Sold: '1', LH_Complete: '1' }).toString();
    return { url: url.href, hasSearch: true };
  },
} as const satisfies SoldSite;

/** We do not know how a search is written into its address, so the link opens the first page. */
export const fanaticsSold = {
  id: 'fanatics_collect',
  name: 'Fanatics Collect',
  linkFor: () => ({ url: 'https://sales-history.fanaticscollect.com/', hasSearch: false }),
} as const satisfies SoldSite;

/** The sites that the app links to without asking the API. It cannot read the setting, so a test compares the two. */
export const SOLD_SITES: readonly SoldSite[] = [ebaySold, fanaticsSold];
