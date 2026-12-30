import type { Answer } from '../../apps/web/src/api/call.ts';
import { addHall, createScene } from './home-scene.ts';
import type { Page } from '@playwright/test';

import type { People, Person, World } from './person.ts';

// A buyer on their way through a show, for the tests of Show mode: a seller has countered, a card is on hold, and other cards
// that they watch or look for are at four more booths.

export type Walk = Awaited<ReturnType<typeof addWalk>>;

/** With six shops. The clocks are 6 and 18 minutes long, as in the drawing. */
export async function addWalk(
  people: People,
  world: World,
  {
    isOwn = true,
    ships = false,
    buyer: known,
  }: { isOwn?: boolean; ships?: boolean; buyer?: Person } = {},
) {
  const scene = createScene(world, { isOwn });
  const hall = await addHall(people);
  const { showId, northside, seventh, second, ramsey } = hall;
  const halfcourt = await people.addSeller({
    displayName: 'Halfcourt Cards',
    table: '214',
    showId,
  });
  const lot3 = await people.addSeller({ displayName: 'Lot 3 Collectibles', table: '3', showId });
  const buyer = known ?? (await people.addPerson({ displayName: 'Riley Chen' }));
  const how = { ships };
  if (ships) {
    for (const seller of [northside, seventh, second, ramsey, halfcourt, lot3]) {
      await people.allowPayouts(seller);
    }
  }
  const young = await scene.sell(northside, 'young', 8_500, '10', how);
  const hachimura = await scene.sell(seventh, 'hachimura', 2_400, '8', how);
  const james = await scene.sell(second, 'james', 4_400, '9', how);
  const rawHarden = await scene.sell(second, 'harden', 6_200, null, how);
  const rawHachimura = await scene.sell(second, 'hachimura', 900, null, how);
  const harden = await scene.sell(ramsey, 'harden', 25_000, '10', how);
  // It has no photo, and nobody can sell such a card online.
  const wembanyama = await scene.sell(ramsey, 'wembanyama', 74_000, '10');
  const wanted = await scene.sell(halfcourt, 'young', 8_800, '10', how);
  const morrell = await scene.sell(lot3, 'morrell', null, null, how);

  for (const id of [james, harden, morrell]) await scene.watch(buyer, id);
  for (const sellerHandle of [second.handle, northside.handle]) {
    await buyer.ask('POST /v1/follows', { body: { sellerHandle } });
  }
  const want = async (itemId: string, maxPriceCents: number) => {
    const { card } = await buyer.ask('GET /v1/listings/{itemId}', { path: { itemId } });
    return buyer.ask('POST /v1/wants', {
      body: { cardId: card?.id, copy: 'slab', grader: 'PSA', grade: '10', maxPriceCents },
    });
  };
  await want(wembanyama, 75_000);
  await want(wanted, 9_000);

  const first = await scene.offer(buyer, young, 75);
  const counter = await northside.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: first.id },
    body: { amountCents: 8_000 },
  });
  await scene.endsIn(counter.id, 6);
  const held = await scene.offer(buyer, hachimura, 22);
  await scene.accept(seventh, held.id);
  await scene.holdEndsIn(held.id, 18);
  const own = await scene.offer(buyer, harden, 225);
  await scene.endsIn(own.id, 24);
  return {
    scene,
    hall: { ...hall, halfcourt, lot3 },
    showId,
    buyer,
    items: {
      young,
      hachimura,
      james,
      rawHarden,
      rawHachimura,
      harden,
      wembanyama,
      wanted,
      morrell,
    },
    offers: { counter: counter.id, held: held.id, own: own.id },
  };
}

export type Booths = Answer<'GET /v1/shows/{showId}/booths'>['booths'];
/** Changes what the API says about who is there, such as how many cards a booth has. */
export async function changeBooths(page: Page, change: (booths: Booths) => Booths): Promise<void> {
  await page.context().route('**/v1/shows/*/booths', async (route) => {
    const answer = await route.fetch();
    const { booths } = (await answer.json()) as { booths: Booths };
    await route.fulfill({ response: answer, json: { booths: change(booths) } });
  });
}
