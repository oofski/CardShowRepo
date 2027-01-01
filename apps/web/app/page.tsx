import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../src/server/describe.ts';
import { readNonce } from '../src/server/nonce.ts';
import { forHome, known } from '../src/server/website.ts';
import { Home } from '../src/site/Home.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { isOpen } = await known();
  return describe({
    path: '/',
    title: 'The convenient marketplace for card shows',
    description: isOpen
      ? 'Your booth stays open before, during and after the show. Buyers see your cards at any time, and ask for the ones they want. Looking is free.'
      : 'Your booth stays open before, during and after the show. Buyers see your cards at any time, and ask for the ones they want. Coming soon. Join the waitlist.',
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  const [all, { listings, shows }, nonce] = await Promise.all([known(), forHome(), readNonce()]);
  return <Home known={all} listings={listings} shows={shows} now={Date.now()} nonce={nonce} />;
}
