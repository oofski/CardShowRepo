import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useMe } from '../../person.tsx';

type Market = Answer<'GET /v1/cards/{cardId}/market'>;
export type Wanted = Answer<'GET /v1/cards/wanted'>['cards'][number];

/**
 * This card in "What people want" (D76). It is there in one grade only, the one that most people look for, and `listing.slab`
 * says which. The API has the number in no other place. The list of its sport has more cards than the one of all sports.
 */
export function useWanted(card: Market['card']): Wanted | undefined {
  // The page that the web server draws for a visitor has all that it shows, so it asks for nothing more.
  const isIn = useMe() !== undefined;
  const { data } = useAnswer(
    'GET /v1/cards/wanted',
    isIn && card ? { query: { sport: card.sport } } : 'skip',
  );
  return data?.cards.find(({ listing }) => listing.card?.id === card?.id);
}

/** 20+. It is a step and never the exact number. */
export const wantedText = ({ wantedBy }: Wanted): string => `${wantedBy.toLocaleString('en-US')}+`;
