import { compsWords, ebaySold } from '@app/domain';

import type { CompsProvider } from './comps.ts';

export const ebay: CompsProvider = {
  ...ebaySold,
  linkFor: (wanted) => ebaySold.linkFor(compsWords(wanted)),
};
