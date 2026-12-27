import { test } from '../../apps/web/test/deals-app/stand-in.ts';
import { check, expect, takePicture } from './person.ts';

test('an offer from both sides until it is sold', async ({ people }) => {
  const seller = await people.addSeller({ displayName: 'Northside Cards', table: '214' });
  const card = await people.addItem(seller, { hasPhoto: true });
  const buyer = await people.addPerson({ displayName: 'Jordan Lee' });

  const page = await buyer.open(`/items/${card.id}`);
  await page.getByRole('button', { name: 'Make offer' }).click();
  await check(page);
  await takePicture(page, 'offer-sheet');
  await page.getByLabel('Your offer').fill('360');
  await page.getByRole('button', { name: 'Send offer: $360' }).click();
  await expect(
    page.getByText(/^Offer sent: \$360\. They have until .+ Nothing is held yet\.$/),
  ).toBeVisible();
  await check(page);
  await takePicture(page, 'offer-sent');

  const shop = await seller.open('/deals');
  await expect(shop.getByText('Your turn')).toBeVisible();
  await check(shop);
  await takePicture(shop, 'deals');
  await shop.getByRole('link', { name: card.player }).click();
  await expect(shop.getByText(/^Jordan Lee offers \$360\. You ask \$420\./)).toBeVisible();
  await check(shop);
  await takePicture(shop, 'offer-answer');
  await shop.getByRole('button', { name: 'Other price' }).click();
  await check(shop);
  await shop.getByLabel('You ask for').fill('380');
  await shop.getByRole('button', { name: 'Send: $380' }).click();
  await expect(shop.getByText(/^You asked for \$380\./)).toBeVisible();

  await page.getByRole('button', { name: 'Accept $380' }).click({ timeout: 15_000 });
  await expect(
    page.getByText(/^It is yours until .+ Pay \$380 at Table 214 and show this page\.$/),
  ).toBeVisible();
  await check(page);
  await takePicture(page, 'hold-buyer');

  await shop.getByRole('button', { name: 'Sold for $380' }).click({ timeout: 15_000 });
  await takePicture(shop, 'hold-seller');
  await shop.getByRole('button', { name: 'Yes, sold for $380' }).click();
  await expect(shop.getByText('Sold to Jordan Lee for $380.')).toBeVisible();
  await expect(page.getByText('You bought it for $380.')).toBeVisible({ timeout: 15_000 });
  await check(page);
  await takePicture(page, 'offer-sold');
});
