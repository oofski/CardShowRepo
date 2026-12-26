import { everyone, type Route } from '../permission-table.ts';

export const rows: Record<string, Route> = {
  // Open to all, because the provider cannot sign in. Only its signature counts.
  'POST /v1/webhooks/stripe': { body: {}, expected: everyone('400 invalid_signature') },
};
