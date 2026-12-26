import { readFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import { expect, it } from 'vitest';

it('lets Supabase take a photo of the size that the app allows, and no larger file', async () => {
  const settings = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8');
  const [, limit] = /^\[storage\]\nfile_size_limit = (\d+) /m.exec(settings) ?? [];
  expect(Number(limit)).toBe(businessConfig.photos.uploadBytes);
});
