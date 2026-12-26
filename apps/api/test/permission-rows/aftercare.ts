import { accounts, type Route, type Scene } from '../permission-table.ts';

/** A sale of the seller in the scene to the bystander. */
const sale = async ({ api, sellerId, bystander }: Scene) => {
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  const { saleId } = await api.addOnlineSale(itemId, { buyerId: bystander.id });
  return { saleId };
};
/** For the two sides of it. Nobody else must see that it exists, also no admin. */
const bothSides = (status: number) => ({
  ...accounts('404 not_found'),
  buyer: status,
  staff: status,
  owner: status,
  ownerAndStaff: status, // they are staff there
});

export const rows: Record<string, Route> = {
  'GET /v1/sales/{saleId}': { params: sale, expected: bothSides(200) },
};
