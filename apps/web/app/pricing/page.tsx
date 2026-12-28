import type { Metadata } from 'next';
import { connection } from 'next/server';

import { describe } from '../../src/server/describe.ts';
import { known } from '../../src/server/website.ts';
import { Pricing } from '../../src/site/Pricing.tsx';

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const { isOpen, payments } = await known();
  // Without the API the page has no prices.
  const hasPlanned = !isOpen && payments !== undefined;
  return describe({
    path: '/pricing',
    title: 'Pricing',
    description: `Browsing and buying are free. No fee when a buyer pays you at your booth.${hasPlanned ? ' The planned prices for sellers.' : ''}`,
    picture: '/site/preview.jpg',
    isIndexed: true,
  });
}

export default async function Page() {
  await connection();
  return <Pricing known={await known()} />;
}
