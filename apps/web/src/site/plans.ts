import type { Answer } from '../api/call.ts';
import { money } from '../text/money.ts';

type Plan = Answer<'GET /v1/settings'>['plans'][number];

/**
 * The plans that a page writes about, with their number of cards and their prices. undefined when the API has never answered:
 * then a page says none of it.
 */
export function plansOf(plans: readonly Plan[]) {
  const planOf = (name: Plan['plan']) => plans.find(({ plan }) => plan === name);
  const withPrice = (plan: Plan | undefined) =>
    plan && plan.monthlyPriceCents !== null
      ? { ...plan, price: money(plan.monthlyPriceCents) }
      : undefined;
  const free = planOf('free');
  const [seller, team] = [withPrice(planOf('seller')), withPrice(planOf('team'))];
  const limit = free?.publishedItemLimit ?? undefined;
  return free && seller && team && limit !== undefined ? { free, seller, team, limit } : undefined;
}
