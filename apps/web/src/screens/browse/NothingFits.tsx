'use client';
import { useState } from 'react';

import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { go, useAddress } from '../../router.tsx';
import { AskForNews } from '../people/AskForNews.tsx';
import { useAccountFirst, useWish } from './account-first.ts';
import { NOTHING_FITS } from './filters.ts';
import { WantSheet } from './WantSheet.tsx';

interface NothingFitsProps {
  /** The words, which are also those for the want list. */
  q: string | undefined;
  /** The filters stand beside this, with a button of their own that clears them. */
  isBeside: boolean;
}

/** For a search or a filter without a card. */
export default function NothingFits({ q, isBeside }: NothingFitsProps) {
  const { path } = useAddress();
  const first = useAccountFirst();
  const [isWanted, setWanted] = useState(false);
  const [isSaved, setSaved] = useState(false);
  useWish(undefined, ({ what }) => setWanted(what === 'want'));
  return (
    <>
      <Empty text={NOTHING_FITS}>
        {q !== undefined && (
          <Button kind="main" onTap={() => first(() => setWanted(true), { what: 'want' })}>
            Tell me when one is for sale
          </Button>
        )}
        {!isBeside && <Button onTap={() => go(path)}>Clear filters</Button>}
      </Empty>
      {isSaved && <AskForNews after="want" />}
      <WantSheet
        {...(q !== undefined && { words: q })}
        isOpen={isWanted}
        onClose={() => setWanted(false)}
        onSaved={() => setSaved(true)}
      />
    </>
  );
}
