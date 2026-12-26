import type { CompsProvider } from './comps.ts';

/** We do not know how a search is written into its address, so the link opens the first page. */
export const fanaticsCollect: CompsProvider = {
  id: 'fanatics_collect',
  name: 'Fanatics Collect',
  linkFor: () => ({ url: 'https://sales-history.fanaticscollect.com/', hasSearch: false }),
};
