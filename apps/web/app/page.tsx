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
    title: 'Every booth, every card.',
    description: isOpen
      ? 'Search the sports cards and sealed wax that sellers bring to card shows, and see which booth has each one. Looking is free and needs no account.'
      : 'A marketplace for sports card singles and sealed wax that works at card shows and online. Coming soon. Join the waitlist.',
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  const [all, { listings, shows }] = await Promise.all([known(), forHome()]);
  return <Home known={all} listings={listings} shows={shows} now={Date.now()} />;
}
