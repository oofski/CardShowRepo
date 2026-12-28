import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../src/server/describe.ts';
import { known } from '../src/server/website.ts';
import { Site } from '../src/site/Site.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return describe({
    path: '/',
    title: 'Every booth, every card.',
    description:
      'Sellers at card shows list their sports cards, and buyers see at which table each one is.',
    isIndexed: true,
  });
}

export default async function Home() {
  await connection();
  return (
    <Site known={await known()} here="/">
      <h1>Every booth, every card.</h1>
    </Site>
  );
}
