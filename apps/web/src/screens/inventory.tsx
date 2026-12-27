'use client';
import { useQuery } from '@tanstack/react-query';

import { cleanUpc } from '@app/domain';

import { useServices, useSession } from '../services.ts';

export default function Inventory() {
  const { call } = useServices();
  const session = useSession();
  const { data, error } = useQuery({
    queryKey: ['me', session?.userId],
    enabled: session !== undefined,
    queryFn: ({ signal }) => call('GET /v1/me', {}, signal),
  });
  return (
    <>
      <h1>Inventory</h1>
      <p>{cleanUpc('012345678905')}</p>
      {session === undefined && <p>Sign in first</p>}
      {error && <p role="alert">{error.message}</p>}
      {data && <p>Hello {data.displayName}</p>}
    </>
  );
}
