'use client';
import { useSend } from '../../api/use-send.ts';
import { type Item, mustReload } from '../../offline/copy.ts';
import { Refused } from '../../parts/Refused.tsx';
import { useMe } from '../../person.tsx';
import { SentSwitch } from './SentSwitch.tsx';

/** Whether people can make an offer for one card that is only shown. It counts at once, and is no part of the form above. */
export function CardOffers({ item: { id, takesCollectionOffers } }: { item: Item }) {
  const change = useSend('PATCH /v1/me/collection/cards/{itemId}', {
    refresh: [
      'GET /v1/collections/{handle}',
      'GET /v1/deals',
      'GET /v1/items/{itemId}',
      'GET /v1/me/collection',
      'GET /v1/offers/{offerId}',
    ],
  });
  const me = useMe();
  // An answer that this phone has from before does not say it, and then nobody has switched anything off.
  const isOffForAll = me?.collection?.takesOffers === false;
  async function turn(takesOffers: boolean) {
    const { error } = await change.send({ path: { itemId: id }, body: { takesOffers } });
    if (error !== undefined) return false;
    if (me && me.sellers.length > 0) mustReload(); // the inventory on this phone knows it too
    return true;
  }
  return (
    <section className="panel stack tight" aria-label="Offers">
      <SentSwitch
        label="Take offers for this card"
        hint={
          isOffForAll
            ? 'You take no offers for your whole collection at the moment.'
            : 'People can make you an offer while you show it. When you switch it off, open offers for it end.'
        }
        isOn={takesCollectionOffers !== false}
        onSend={turn}
      />
      <Refused by={change} />
    </section>
  );
}
