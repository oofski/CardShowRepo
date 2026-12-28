import type { Known } from '../site/Site.tsx';
import { presentSettings } from './public-api.ts';
import { webConfig } from './settings.ts';

/** For every page of the website. The numbers are those of the API, and never written into a text. */
export async function known(): Promise<Known> {
  const { appName, supportEmail, terms, privacy } = webConfig().settings;
  const settings = await presentSettings();
  return {
    appName,
    supportEmail,
    hasTerms: terms.length > 0,
    hasPrivacy: privacy.length > 0,
    payments: settings?.onlinePayments,
    minimumAge: settings?.minimumAge,
    times: settings?.times,
    plans: settings?.plans ?? [],
    hasPhoneNews: (settings?.pushKey ?? null) !== null,
  };
}
