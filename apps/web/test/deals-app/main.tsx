import '@fontsource-variable/inter/wght.css';
import '../../src/look/tokens.css';
import '../../src/look/components.css';

import { createRoot } from 'react-dom/client';

import { App } from '../../src/app.tsx';
import type { AppSettings } from '../../src/server/settings.ts';

/** From stand-in.ts, which builds this page. */
declare const SETTINGS: AppSettings;

const root = document.querySelector('#root');
if (root === null) throw new Error('No place for the page');
createRoot(root).render(<App settings={SETTINGS} />);
