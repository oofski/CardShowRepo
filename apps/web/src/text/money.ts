/** 42000 -> $420, 28950 -> $289.50, 115000 -> $1,150 */
export function money(cents: number): string {
  return (cents < 0 ? '-$' : '$') + plainMoney(Math.abs(cents));
}

/** The same for a field, which has its $ in front of it. */
export function plainMoney(cents: number): string {
  const dollars = Math.trunc(cents / 100).toLocaleString('en-US');
  const rest = cents % 100;
  return rest === 0 ? dollars : `${dollars}.${String(rest).padStart(2, '0')}`;
}

/** The API takes no more. */
const MOST_CENTS = 1_000_000_000;

/**
 * What somebody has typed, as whole cents. null = nothing. undefined = not an amount: "1,25" can be 1.25 or a slip in
 * 1,250, and with money we do not guess.
 */
export function readMoney(text: string): number | null | undefined {
  const typed = text.trim().replace(/^\$\s*/, '');
  if (typed === '') return text.includes('$') ? undefined : null;
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{0,2}))?$/.exec(typed);
  const [, dollars, rest] = match ?? [];
  if (dollars === undefined && !rest) return undefined;
  const cents =
    Number((dollars ?? '0').replaceAll(',', '')) * 100 + Number((rest ?? '').padEnd(2, '0'));
  return cents <= MOST_CENTS ? cents : undefined;
}

export const NOT_MONEY = 'Write it as 40 or 40.50.';

/** What a listing says about its price. A teaser says nothing, and nobody may guess it from the page. */
export function priceText({
  state,
  cents,
}: {
  state: 'amount' | 'ask' | 'coming_soon';
  cents: number | null;
}): string {
  if (state === 'coming_soon') return 'Coming soon';
  return state === 'ask' || cents === null ? 'Ask me' : money(cents);
}
