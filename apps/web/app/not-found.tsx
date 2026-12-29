import { connection } from 'next/server';

import { webConfig } from '../src/server/settings.ts';

/**
 * Without a style of its own: that of Next is written into the page, and our policy allows none of these. While the app is
 * coming soon it leads to the home page, as all of the website does.
 */
export default async function NotFound() {
  await connection();
  const { isOpen } = webConfig().site;
  return (
    <main className="empty">
      <h1>This is not here.</h1>
      <p>The address is wrong, or the page is gone.</p>
      <a className="button second" href={isOpen ? '/cards' : '/'}>
        {isOpen ? 'All cards' : 'To the home page'}
      </a>
    </main>
  );
}
