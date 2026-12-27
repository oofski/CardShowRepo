'use client';
import { useQuery } from '@tanstack/react-query';

import { useServices } from '../services.ts';
import { Link } from '../ui/router.tsx';

export default function AllCards() {
  const { call } = useServices();
  const { data, error } = useQuery({
    queryKey: ['listings'],
    queryFn: ({ signal }) => call('GET /v1/listings', { query: { limit: 20 } }, signal),
  });
  return (
    <>
      <h1>All cards</h1>
      {error && <p role="alert">{error.message}</p>}
      {data && <p>{data.total.count} results</p>}
      <ul>
        {data?.listings.map((listing) => (
          <li key={listing.id}>
            <Link href={`/listings/${listing.id}`}>
              {listing.card?.player ?? listing.sealedProduct?.name}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
