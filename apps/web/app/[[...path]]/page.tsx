import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import { App } from '../../src/app.tsx';
import { webConfig } from '../../src/server/settings.ts';
import { isOurs, version } from '../../src/server/version.ts';

/** How the service worker knows that a page and its list of files belong together. */
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return { other: { version: (await version()).id } };
}

/**
 * One page for every screen. Phones keep it and open it for every address and everybody, so nothing in it may depend on
 * the address, the time or the person.
 */
export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) {
  await connection(); // the settings and the policy of the moment, and not those of the build
  if (!isOurs((await params).path?.[0])) notFound();
  return <App settings={webConfig().settings} />;
}
