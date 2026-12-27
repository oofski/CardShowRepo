import { useEffect, useEffectEvent, useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import { useCopy } from '../../offline/copy.ts';
import type { AddBody } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';

export interface Box {
  /** new: nobody has added it yet. later: the API did not say it. offline: nobody could be asked. */
  state: 'looking' | 'known' | 'new' | 'later' | 'offline';
  name?: string;
  body?: Pick<AddBody, 'sealedProductId' | 'sealedProduct'>;
}

/** Which box has this barcode: by what is on this phone, and else by the API. Nobody has to wait for the answer. */
export function useBox(upc: string | undefined, sellerId: string): Box {
  const { items } = useCopy();
  const waiting = useWaiting();
  const scan = useSend('POST /v1/scan/upc');
  const [answered, setAnswered] = useState<{ upc: string; box: Box }>();
  const own = upc === undefined ? undefined : findOwn(upc);
  const isUnknown = own === undefined;

  function findOwn(code: string): Box | undefined {
    const item = items.find(({ sealedProduct }) => sealedProduct?.upc === code);
    if (item?.sealedProduct) {
      const name = cardName({ sealedProduct: item.sealedProduct }).spoken;
      return { state: 'known', name, body: { sealedProductId: item.sealedProduct.id } };
    }
    for (const entry of waiting) {
      if (entry.kind !== 'add' || entry.sellerId !== sellerId) continue;
      const { sealedProduct } = entry.body;
      if (sealedProduct?.upc !== code) continue;
      return { state: 'known', name: cardName({ sealedProduct }).spoken, body: { sealedProduct } };
    }
    return undefined;
  }

  const ask = useEffectEvent((code: string) => scan.send({ body: { sellerId, code } }));
  useEffect(() => {
    if (upc === undefined || !isUnknown) return;
    let isOver = false;
    run(async () => {
      const { answer, error } = await ask(upc);
      if (isOver) return;
      const product = answer?.product;
      let box: Box = { state: !error ? 'new' : error.code === 'offline' ? 'offline' : 'later' };
      if (product) {
        const name = cardName({ sealedProduct: product }).spoken;
        box = { state: 'known', name, body: { sealedProductId: product.id } };
      }
      setAnswered({ upc, box });
    });
    return () => {
      isOver = true;
      setAnswered(undefined); // the next time the API can have another answer
    };
  }, [isUnknown, upc]);

  return own ?? (answered?.upc === upc ? answered?.box : undefined) ?? { state: 'looking' };
}
