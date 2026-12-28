import { later } from '../../later.ts';

// Three pages have these, and open sooner without them.
export const usePhotoParts = later(() => import('./photo-parts.ts'));
export const useStockParts = later(() => import('./stock-parts.ts'));
