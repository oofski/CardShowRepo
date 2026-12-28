import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import { App } from '../../../../src/app.tsx';
import { isId } from '../../../../src/public/address.ts';
import { describe } from '../../../../src/server/describe.ts';
import { lookUp, sendRobotsAway } from '../../../../src/server/public-api.ts';
import { webConfig } from '../../../../src/server/settings.ts';
import { cardName } from '../../../../src/text/card-name.ts';

interface Props {
  params: Promise<{ itemId: string }>;
}

async function look({ params }: Props) {
  await connection();
  const { itemId } = await params;
  if (!isId(itemId)) notFound();
  return lookUp('GET /v1/listings/{itemId}', { path: { itemId } });
}

/** For whoever gets the link in a chat. It is there for days only, so it never stands in a search engine. */
export async function generateMetadata(props: Props): Promise<Metadata> {
  const listing = await look(props);
  if (listing.state !== 'found') return {};
  const { id, price, photo } = listing.data;
  return describe({
    path: `/items/${id}`,
    title: cardName(listing.data).spoken,
    description:
      price.state === 'coming_soon' ? 'Coming soon.' : 'Photos, price and where to see it.',
    picture: photo?.large,
    isIndexed: false,
  });
}

/** The page itself is that of the app: it has the number of a slab, which nobody should find with a search. */
export default async function ItemPage(props: Props) {
  const { state } = await look(props);
  if (state === 'gone') notFound();
  if (state === 'unknown') await sendRobotsAway();
  return <App settings={webConfig().settings} />;
}
