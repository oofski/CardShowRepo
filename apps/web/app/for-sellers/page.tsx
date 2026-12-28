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
    description: `Put the cards of your booth online. Choose what buyers see, and get offers while you stand at your booth.${isOpen ? '' : ' Coming soon.'}`,
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  return <Sellers known={await known()} />;
}
