'use client';
import { useMe } from '../../person.tsx';
import { useAddress } from '../../router.tsx';

/** The list from which somebody has opened an own card: its page has an address in both. */
export const useOwnList = (): '/inventory' | '/collection' =>
  /^\/collection(?:\/|$)/.test(useAddress().path) ? '/collection' : '/inventory';

/** The page of an own card that an offer or a conversation is about. Without a shop it is in the collection. */
export function useOwnCard(): (itemId: string) => string {
  const hasShop = (useMe()?.sellers.length ?? 0) > 0;
  return (itemId) => `${hasShop ? '/inventory' : '/collection'}/${itemId}`;
}
