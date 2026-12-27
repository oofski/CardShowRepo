import { useEffect, useEffectEvent, useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import type { Scanned } from '../../capture/accept.ts';
import { run } from '../../run.ts';

/**
 * The id of a card with this number that this phone does not know, because it is sold or a colleague has just added it.
 * Only the API can say it, and nobody has to wait for that.
 */
export function useElsewhere(scanned: Scanned | undefined, sellerId: string): string | undefined {
  const scan = useSend('POST /v1/scan/cert');
  const [found, setFound] = useState<{ certNumber: string; itemId: string | undefined }>();
  const slab = scanned?.what === 'slab' ? scanned : undefined;
  const { grader, certNumber } = slab ?? {};
  const ask = useEffectEvent((body: { grader: NonNullable<typeof grader>; code: string }) =>
    scan.send({ body: { sellerId, ...body } }),
  );
  useEffect(() => {
    if (grader === undefined || certNumber === undefined) return;
    run(async () => {
      const { answer } = await ask({ grader, code: certNumber });
      setFound({ certNumber, itemId: answer?.itemIds[0] });
    });
  }, [grader, certNumber]);
  return found?.certNumber === certNumber ? found?.itemId : undefined;
}
