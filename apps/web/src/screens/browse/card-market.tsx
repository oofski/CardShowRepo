'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { replace } from '../../router.tsx';
import { Market } from './Market.tsx';

const ROUTE = 'GET /v1/cards/{cardId}/market';

export default function CardMarket({ id }: { id: string }) {
  const market = useAnswer(ROUTE, { path: { cardId: id } });
  const queries = useQueryClient();
  const { data } = market;
  const newId = data?.card?.id;
  useEffect(() => {
    if (newId === undefined || newId === id) return;
    // Two cards that are the same were joined. An old link goes on with the one that is left, and nobody has to know.
    queries.setQueryData([ROUTE, { path: { cardId: newId } }], data);
    replace(`/cards/${newId}${location.search}`);
  }, [newId, id, data, queries]);
  return <Market by={market} product={{ cardId: id }} />;
}
