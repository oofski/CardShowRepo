'use client';
import { type ComponentProps, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { useMe } from '../../person.tsx';
import { BidSheet } from '../deals/BidSheet.tsx';
import { useAccountFirst } from './account-first.ts';

type About = ComponentProps<typeof BidSheet>['about'];
type Bid = Answer<'GET /v1/bids'>['bids'][number];

/** The open bid of this person for the same thing. A new one takes its place, so the sheet has to know it. */
export function ownBid(bids: readonly Bid[], about: About): Bid | undefined {
  return bids.find(({ cardId, sealedProductId, slab }) =>
    'cardId' in about
      ? cardId === about.cardId &&
        slab?.grader === about.slab.grader &&
        slab.grade === about.slab.grade
      : sealedProductId === about.sealedProductId,
  );
}

const OPEN = { query: { tab: 'open', limit: 100 } } as const;
export function useOwnBids(isWanted: boolean) {
  const isIn = useMe() !== undefined;
  return useAnswer('GET /v1/bids', isIn && isWanted ? OPEN : 'skip');
}

/** Only with payments on. `kind`: as of a <Button>. */
export function PlaceBid({ about, kind = 'quiet' }: { about: About; kind?: 'second' | 'quiet' }) {
  const first = useAccountFirst();
  const [isOpen, setOpen] = useState(false);
  const { data } = useOwnBids(isOpen);
  const replaces = data && ownBid(data.bids, about);
  return (
    <>
      <Button kind={kind} onTap={() => first(() => setOpen(true))}>
        Place bid
      </Button>
      <BidSheet
        about={about}
        {...(replaces && { replaces })}
        isOpen={isOpen}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
