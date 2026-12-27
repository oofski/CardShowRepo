import { ask } from '../../parts/ask.tsx';

/** Nobody gives a card away because of a slip. */
export const isFree = (): Promise<boolean> =>
  ask({
    title: 'Really $0?',
    text: 'Leave it empty, and buyers see “Ask me”.',
    yes: 'Yes, $0',
    no: 'No',
    careful: true,
  });
