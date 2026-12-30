'use client';
import { useAnswer } from '../../api/use-answer.ts';
import { Market } from './Market.tsx';

export default function BoxMarket({ id }: { id: string }) {
  const market = useAnswer('GET /v1/boxes/{boxId}/market', { path: { boxId: id } });
  return <Market by={market} product={{ sealedProductId: id }} />;
}
