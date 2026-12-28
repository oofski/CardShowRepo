import { type Shop, useMe } from '../../person.tsx';

/** The pages for owners are always about their own shop, also when they work for others too. */
export const useOwnShop = (): Shop | undefined =>
  useMe()?.sellers.find(({ role }) => role === 'owner');
