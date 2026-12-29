import type { Metadata } from 'next';
import { connection } from 'next/server';

import type { Query } from '../../../../src/public/address.ts';
import { collectionPage, describeCollection } from '../../../../src/public/collection.tsx';

interface Props {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Query>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await connection();
  return describeCollection((await params).handle);
}

export default async function CollectionPage({ params, searchParams }: Props) {
  await connection();
  return collectionPage((await params).handle, await searchParams);
}
