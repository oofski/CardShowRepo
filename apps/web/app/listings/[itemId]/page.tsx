import type { Metadata } from 'next';
import { connection } from 'next/server';
import { cache } from 'react';

import { ApiError, createCall } from '../../../src/api/call.ts';
import { App } from '../../../src/app.tsx';
import { settings } from '../../../src/server/settings.ts';

const load = cache(async (itemId: string) => {
  await connection();
  const call = createCall({ apiUrl: settings().apiUrl, token: async () => undefined });
  return call('GET /v1/listings/{itemId}', { path: { itemId } }).catch((error: unknown) => {
    if (error instanceof ApiError) return undefined;
    throw error;
  });
});
export async function generateMetadata({
  params,
}: PageProps<'/listings/[itemId]'>): Promise<Metadata> {
  const listing = await load((await params).itemId);
  return {
    title: listing?.card
      ? `${listing.card.player} ${listing.card.year} ${listing.card.setName}`
      : 'Card',
  };
}
/** What a search engine reads. In the browser the same app takes over. */
export default async function Page({ params }: PageProps<'/listings/[itemId]'>) {
  const listing = await load((await params).itemId);
  return <App settings={settings()} first={<h1>{listing?.card?.player ?? 'Card'}</h1>} />;
}
