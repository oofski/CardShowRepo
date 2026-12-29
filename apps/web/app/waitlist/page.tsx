import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { connection } from 'next/server';

import { describe } from '../../src/server/describe.ts';
import { presentSettings } from '../../src/server/public-api.ts';
import { webConfig } from '../../src/server/settings.ts';
import { known } from '../../src/server/website.ts';
import { Waitlist } from '../../src/site/Waitlist.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { appName } = webConfig().settings;
  return describe({
    path: '/waitlist',
    title: 'Join the waitlist',
    description: `${appName} is coming soon. It is the convenient marketplace for card shows. Leave your email, and we write to you when it opens.`,
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  const { settings, site } = webConfig();
  // Not for good: a phone would remember that, also when the website is closed again.
  if (site.isOpen) redirect('/sign-up');
  const keepDays = (await presentSettings())?.waitlistDays;
  return <Waitlist known={await known()} apiUrl={settings.apiUrl} keepDays={keepDays} />;
}
