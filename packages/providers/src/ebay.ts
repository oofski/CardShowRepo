import { type CompsProvider, compsWords } from './comps.ts';

/** What was sold there lately. People may have to sign in there before they see it. */
export const ebay: CompsProvider = {
  id: 'ebay',
  name: 'eBay',
  linkFor(wanted) {
    const url = new URL('https://www.ebay.com/sch/i.html');
    url.search = new URLSearchParams({
      _nkw: compsWords(wanted),
      LH_Sold: '1',
      LH_Complete: '1',
    }).toString();
    return { url: url.href, hasSearch: true };
  },
};
