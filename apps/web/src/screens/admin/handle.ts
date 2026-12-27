/** What somebody has typed or pasted as a short name, with or without its @. Empty when it cannot be one. */
export const toHandle = (text: string): string => {
  const handle = text.trim().replace(/^@/, '').toLowerCase();
  return /^\w+$/.test(handle) ? handle : '';
};

export const NOBODY = 'We do not find anybody with this name.';
