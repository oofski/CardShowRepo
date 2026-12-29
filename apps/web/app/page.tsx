import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../src/server/describe.ts';
import { forHome, known } from '../src/server/website.ts';
import { Home } from '../src/site/Home.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { isOpen } = await known();
  return describe({
    path: '/',
    title: 'The online market for card shows',
    description: isOpen
      ? 'See the cards that sellers bring to card shows, and which booth has each one. One place for inventory, deals, want lists and sales. Looking is free.'
      : 'Sellers and buyers at card shows get one place for inventory, deals, want lists and payments. Coming soon. Join the waitlist.',
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  const [all, { listings, shows }] = await Promise.all([known(), forHome()]);
  return <Home known={all} listings={listings} shows={shows} now={Date.now()} />;
}
