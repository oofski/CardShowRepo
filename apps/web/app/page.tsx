import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../src/server/describe.ts';
import { known } from '../src/server/website.ts';
import { Site } from '../src/site/Site.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return describe({
    path: '/',
    title: 'sports cards at card shows',
    description:
      'Search the sports cards that sellers bring to card shows, and see at which table each one is. Looking is free and needs no account.',
    isIndexed: true,
  });
}

export default async function Home() {
  await connection();
  return (
    <Site known={await known()} here="/">
      <h1>Find the card. Go to the table.</h1>
    </Site>
  );
}
