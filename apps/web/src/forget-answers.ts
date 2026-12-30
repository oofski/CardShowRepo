/**
 * For a page that breaks at each start (app/error.tsx): forgets what the API has said last, in the names of kept.ts. What
 * somebody has typed or saved stays. While testing only that of the test world goes (world.ts). It imports none of the two,
 * because that page has to work when one of them is broken, and is on the phone twice.
 */
export function forgetAnswers(): void {
  const room = localStorage.getItem('testing') === null ? '' : 'testing-';
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(room)) continue;
    if (/^(settings|u:[^:]+:(me|copy))$/.test(key.slice(room.length))) localStorage.removeItem(key);
  }
}
