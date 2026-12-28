import type { Metadata } from 'next';
import { connection } from 'next/server';

import type { Query } from '../../../../src/public/address.ts';
import { describeMarket, marketPage } from '../../../../src/public/market.tsx';

interface Props {
  params: Promise<{ boxId: string }>;
  searchParams: Promise<Query>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  return describeMarket('boxes', (await params).boxId);
}

export default async function BoxPage({ params, searchParams }: Props) {
  await connection();
  return marketPage('boxes', (await params).boxId, await searchParams);
}
