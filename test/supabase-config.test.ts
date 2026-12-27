import { readFile } from 'node:fs/promises';

import { businessConfig } from '@app/config';
import { expect, it } from 'vitest';

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

it('lets Supabase take a photo of the size that the app allows, and no larger file', async () => {
  const settings = await read('supabase/config.toml');
  const [, limit] = /^\[storage\]\nfile_size_limit = (\d+) /m.exec(settings) ?? [];
  expect(Number(limit)).toBe(businessConfig.photos.uploadBytes);
});

it('has no limit for mails that would never reach Supabase', async () => {
  const settings = await read('supabase/config.toml');
  // Its command line leaves this one out, with no more than a note, unless the mail service is in the file too.
  expect(/^email_sent/m.test(settings)).toBe(/^\[auth\.email\.smtp\]/m.test(settings));
});

it.each(['sbp_', 'sbp_v0_', 'sbp_oauth_'])(
  'the search for secrets knows the tokens that begin with %s',
  async (start) => {
    const [, rule = ''] =
      /id = "supabase-access-token"[^[]*regex = '''(.*)'''/.exec(await read('.gitleaks.toml')) ??
      [];
    expect(`login --token ${start}${'0a'.repeat(20)} now`).toMatch(new RegExp(rule));
  },
);
