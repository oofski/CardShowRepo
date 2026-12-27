'use client';
import { useMe } from '../../person.tsx';

/** Whether this person works for the shop with this handle. They cannot buy there, follow it or report it. */
export function useIsOwn(handle: string | undefined): boolean {
  const shops = useMe()?.sellers ?? [];
  return shops.some(({ seller }) => seller.handle === handle);
}
