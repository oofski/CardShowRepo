import { connection } from 'next/server';

import { App } from '../../src/app.tsx';
import { webConfig } from '../../src/server/settings.ts';

/** Sold, private, taken down or never here: nobody learns which. The app says what somebody can do now. */
export default async function Gone() {
  await connection();
  return <App settings={webConfig().settings} />;
}
