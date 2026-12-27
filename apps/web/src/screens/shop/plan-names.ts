import type { SellerPlan } from '../../api/schema.ts';

export const PLAN_NAMES: Record<SellerPlan['plan'], string> = {
  free: 'Free plan',
  seller: 'Seller plan',
  team: 'Team plan',
  corporate: 'Corporate plan',
};
