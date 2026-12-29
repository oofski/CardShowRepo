import type { Metadata } from 'next';
import { connection } from 'next/server';

import type { Query } from '../../../../src/public/address.ts';
import { describeMarket, marketPage } from '../../../../src/public/market.tsx';

interface Props {
  params: Promise<{ cardId: string }>;
  searchParams: Promise<Query>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  return describeMarket('cards', (await params).cardId);
}

export default async function CardPage({ params, searchParams }: Props) {
  await connection();
  return marketPage('cards', (await params).cardId, await searchParams);
}
