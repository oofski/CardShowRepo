'use client';
import { useAnswer } from '../../api/use-answer.ts';
import { Market } from './Market.tsx';

export default function BoxMarket({ id }: { id: string }) {
  return <Market by={useAnswer('GET /v1/boxes/{boxId}/market', { path: { boxId: id } })} />;
}
