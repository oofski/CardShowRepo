import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../../src/server/describe.ts';
import { known } from '../../src/server/website.ts';
import { Buyers } from '../../src/site/Buyers.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { isOpen } = await known();
  return describe({
    path: '/for-buyers',
    title: 'For buyers',
    description: `See which booth has the card before you walk the floor. Keep your want list and your deals in one place. Looking is free.${isOpen ? '' : ' Coming soon.'}`,
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  return <Buyers known={await known()} />;
}
