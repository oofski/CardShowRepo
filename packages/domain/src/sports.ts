/** Trading card games are out of scope (PRD section 8). */
export const SPORTS = [
  'baseball',
  'basketball',
  'football',
  'hockey',
  'soccer',
  'golf',
  'tennis',
  'boxing',
  'mma',
  'wrestling',
  'racing',
  'cricket',
  'multi_sport',
  'other',
] as const;
export type Sport = (typeof SPORTS)[number];
