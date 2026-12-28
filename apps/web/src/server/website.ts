import { CARDS_ASKED, cardsForHome, showsForHome } from '../site/pick.ts';
import type { Known } from '../site/Site.tsx';
import { lookUp, presentSettings } from './public-api.ts';
import { webConfig } from './settings.ts';

/** For every page of the website. The numbers are those of the API, and never written into a text. */
export async function known(): Promise<Known> {
  const { site, settings: app } = webConfig();
  const settings = await presentSettings();
  return {
    appName: app.appName,
    supportEmail: app.supportEmail,
    isOpen: site.isOpen,
    hasTerms: app.terms.length > 0,
    hasPrivacy: app.privacy.length > 0,
    payments: settings?.onlinePayments,
    minimumAge: settings?.minimumAge,
    times: settings?.times,
    processing: settings?.processing,
    plans: settings?.plans ?? [],
    hasPhoneNews: (settings?.pushKey ?? null) !== null,
  };
}

/** The cards and the shows of the home page. None while the app is coming soon, or when the API does not answer. */
export async function forHome() {
  if (!webConfig().site.isOpen) return { listings: [], shows: [] };
  const [cards, shows] = await Promise.all([
    lookUp('GET /v1/listings', { query: { priced: 'true', limit: CARDS_ASKED } }),
    lookUp('GET /v1/shows', {}),
  ]);
  return {
    listings: cards.state === 'found' ? cardsForHome(cards.data.listings) : [],
    shows: shows.state === 'found' ? showsForHome(shows.data.shows) : [],
  };
}
