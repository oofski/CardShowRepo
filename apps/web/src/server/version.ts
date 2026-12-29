import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { serviceWorker } from './service-worker.ts';
import { type WebConfig, webConfig } from './settings.ts';

export interface Version {
  /** Changes with the build and with the settings, so that both reach the phones. */
  id: string;
  /** What /sw.js sends. */
  script: string;
}

/** The first parts of the addresses in screens.ts, from next.config.ts. */
const SCREENS = (process.env['SCREENS'] ?? '').split(' ');

/** Whether the app has something at this address. Else a missing file would be a page, and phones would keep it. */
export const isOurs = (part = '') => part === 'shell' || SCREENS.includes(part);

const isDevelopment = process.env.NODE_ENV === 'development';

/** The files of the build in `folder`, by their address. */
async function listFiles(folder: string): Promise<string[]> {
  const found = await readdir(join(folder, 'static'), { recursive: true, withFileTypes: true });
  const manifest = await readFile(join(folder, 'build-manifest.json'), 'utf8');
  // Only for browsers that cannot run the app anyway.
  const { polyfillFiles } = JSON.parse(manifest) as { polyfillFiles: string[] };
  return found
    .filter((one) => one.isFile())
    .map((one) =>
      join(one.parentPath, one.name)
        .slice(folder.length + 1)
        .replaceAll('\\', '/'),
    )
    .filter((path) => !path.endsWith('.map') && !polyfillFiles.includes(path))
    .map((path) => `/_next/${path}`)
    .toSorted();
}

export async function describeVersion(
  folder: string,
  { settings, hasServiceWorker }: Pick<WebConfig, 'settings' | 'hasServiceWorker'>,
): Promise<Version> {
  const all = hasServiceWorker ? await listFiles(folder) : [];
  const later = all.filter((path) => path.endsWith('.wasm'));
  const lists = {
    files: all.filter((path) => !later.includes(path)),
    later,
    screens: hasServiceWorker ? SCREENS : [],
  };
  // Not the text of the function: the page and /sw.js have a copy each, and their short names can differ.
  const build = hasServiceWorker ? await readFile(join(folder, 'BUILD_ID'), 'utf8') : 'off';
  const text = JSON.stringify([build, lists, settings]);
  const id = createHash('sha256').update(text).digest('hex').slice(0, 16);
  const values = JSON.stringify({ version: id, ...lists });
  return { id, script: `(${serviceWorker.toString()})(self, ${values});\n` };
}

let known: Promise<Version> | undefined;
/**
 * Of this server. In development nothing is kept, as when it is switched off. The same at an address of before: a phone that
 * has the app from there forgets its files, asks us for the next page, and is led to the present address.
 */
export function version(host = ''): Promise<Version> {
  const config = webConfig();
  const folder = join(process.cwd(), '.next');
  if (config.site.formerHosts.includes(host.toLowerCase())) {
    return describeVersion(folder, { ...config, hasServiceWorker: false });
  }
  known ??= describeVersion(folder, {
    ...config,
    hasServiceWorker: config.hasServiceWorker && !isDevelopment,
  });
  return known;
}
