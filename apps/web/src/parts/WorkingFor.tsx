'use client';
import type { Answer } from '../api/call.ts';
import { chooseShop, type Shop, useMe, useShop } from '../person.tsx';
import { Select } from './Field.tsx';

type Named = Shop & { seller?: Answer<'GET /v1/booths/{boothId}'>['seller'] };
const nameOf = ({ seller, role }: Named) =>
  seller?.displayName ?? (role === 'owner' ? 'My shop' : 'Another shop');

/** Only for somebody who works for several shops. Everything on the page is about the one that is chosen here. */
export function WorkingFor() {
  const shops = useMe()?.sellers ?? [];
  const shop = useShop();
  if (shop === undefined || shops.length < 2) return null;
  return (
    <Select
      label="Working for"
      value={shop.sellerId}
      onValue={chooseShop}
      options={shops.map((one) => ({ value: one.sellerId, label: nameOf(one) }))}
    />
  );
}
