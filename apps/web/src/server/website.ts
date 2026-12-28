import type { Known } from '../site/Site.tsx';
import { presentSettings } from './public-api.ts';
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
