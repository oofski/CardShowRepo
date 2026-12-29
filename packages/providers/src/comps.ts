import type { CardIdentity, Slab } from '@app/domain';

/** It lies there because the app needs it too, and cannot use this package. */
export { compsWords } from '@app/domain';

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
