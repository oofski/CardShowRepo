import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../../src/server/describe.ts';
import { known } from '../../src/server/website.ts';
import { Sellers } from '../../src/site/Sellers.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { isOpen } = await known();
  return describe({
    path: '/for-sellers',
    title: 'For sellers',
    description: `Your booth stays open before, during and after the show, so your inventory never stalls. Buyers see what you have, and ask for the cards they want.${isOpen ? '' : ' Coming soon.'}`,
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  return <Sellers known={await known()} />;
}
