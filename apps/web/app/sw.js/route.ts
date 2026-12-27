import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { settings } from '../../src/server/settings.ts';
import { source } from '../../src/server/worker-source.ts';

let text: Promise<string> | undefined;
/** All files of this version, so that every screen opens without a connection. Another version is another worker. */
async function write(): Promise<string> {
  const folder = join(process.cwd(), '.next/static');
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = found
    .filter((one) => one.isFile() && !one.name.endsWith('.map'))
    .map((one) => `/_next/static/${join(one.parentPath, one.name).slice(folder.length + 1)}`);
  return `const FILES = ${JSON.stringify(files.sort())};\nconst RELEASE = ${JSON.stringify(settings().release)};\n${source}`;
}
export const dynamic = 'force-dynamic';
export async function GET() {
  text ??= write();
  return new Response(await text, {
    headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' },
  });
}
