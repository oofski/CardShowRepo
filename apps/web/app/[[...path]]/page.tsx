import { connection } from 'next/server';

import { settings } from '../../src/server/settings.ts';
import { App } from '../../src/app.tsx';

/** One page for every screen of the app. It holds nothing personal: the server never knows who asks. */
export default async function Page() {
  await connection(); // the settings and the nonce of the moment, and not those of the build
  return <App settings={settings()} />;
}
