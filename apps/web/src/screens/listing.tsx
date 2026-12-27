'use client';
import { useQuery } from '@tanstack/react-query';

import { useServices } from '../services.ts';

export default function ListingScreen({ id }: { id: string }) {
  const { call } = useServices();
  const { data, error } = useQuery({
    queryKey: ['listing', id],
    queryFn: ({ signal }) => call('GET /v1/listings/{itemId}', { path: { itemId: id } }, signal),
  });
  return (
    <>
      <h1>{data?.card?.player ?? 'Card'}</h1>
      {error && <p role="alert">{error.message}</p>}
      <p>{typeof data?.price.cents !== 'number' ? 'Ask me' : `$${data.price.cents / 100}`}</p>
    </>
  );
}
