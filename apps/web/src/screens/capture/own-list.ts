'use client';
import { useAddress } from '../../router.tsx';

/** The list from which somebody has opened an own card: its page has an address in both. */
export const useOwnList = (): '/inventory' | '/collection' =>
  /^\/collection(?:\/|$)/.test(useAddress().path) ? '/collection' : '/inventory';
