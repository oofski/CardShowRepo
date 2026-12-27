'use client';
import { chooseShop, useMe, useShop } from '../person.tsx';
import { Select } from './Field.tsx';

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
      options={shops.map(({ sellerId, seller }) => ({
        value: sellerId,
        label: seller.displayName,
      }))}
    />
  );
}
