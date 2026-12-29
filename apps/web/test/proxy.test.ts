import { NextRequest } from 'next/server';
import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('APP_ENV', 'local');
  vi.stubEnv('APP_URL', 'https://cards.example.com');
  vi.stubEnv('FORMER_APP_URLS', 'https://pilot.example.net https://Old.Example.org');
});

/** As Next calls it: with the address of the container, and the header of the visitor. */
async function open(host: string, path: string): Promise<Response> {
  const { proxy } = await import('../proxy.ts');
  return proxy(new NextRequest(`http://0.0.0.0:3000${path}`, { headers: { host } }));
}

// Next itself takes a second slash away before it asks us, so no test in a browser gets here with one.
it.each([
  ['/', 'https://cards.example.com/'],
  ['/cards?q=a%26b&grade=9.5', 'https://cards.example.com/cards?q=a%26b&grade=9.5'],
  ['//evil.example', 'https://cards.example.com//evil.example'],
  ['//evil.example/x?y=//z', 'https://cards.example.com//evil.example/x?y=//z'],
  ['///evil.example', 'https://cards.example.com///evil.example'],
  ['/\\evil.example', 'https://cards.example.com//evil.example'],
  ['/@evil.example', 'https://cards.example.com/@evil.example'],
  ['/https://evil.example', 'https://cards.example.com/https://evil.example'],
])('www%s leads to our own address', async (path, location) => {
  const answer = await open('www.cards.example.com', path);
  expect([answer.status, answer.headers.get('location')]).toEqual([308, location]);
  expect(new URL(location).host).toBe('cards.example.com');
});

it.each(['pilot.example.net', 'old.example.org', 'OLD.example.org'])(
  'an address of before leads to ours, and so does a code that was printed with it: %s',
  async (host) => {
    const answer = await open(host, '/sellers/old_town?from=code');
    expect([answer.status, answer.headers.get('location')]).toEqual([
      308,
      'https://cards.example.com/sellers/old_town?from=code',
    ]);
    expect((await open(host, '//evil.example')).headers.get('location')).toBe(
      'https://cards.example.com//evil.example',
    );
  },
);

it('whoever comes back to the start from a sign-in that is over goes on to the door of our team', async () => {
  const query = '?error=invalid_request&error_code=bad_oauth_state&error_description=OAuth+state';
  const answer = await open('cards.example.com', `/${query}`);
  expect([answer.status, answer.headers.get('location')]).toEqual([
    307,
    `https://cards.example.com/portal${query}`,
  ]);
  // Only from there, and only with that.
  for (const path of [`/portal${query}`, `/cards${query}`, '/', '/?error=x', '/?utm_source=x']) {
    expect((await open('cards.example.com', path)).headers.get('location')).toBeNull();
  }
});

it('every other request goes on to its page, with a policy of its own', async () => {
  for (const host of [
    'cards.example.com',
    'www.',
    'www.pilot.example.net',
    'www.evil.example',
    'evil.example',
    '',
  ]) {
    const answer = await open(host, '/cards');
    expect([answer.status, answer.headers.get('location')]).toEqual([200, null]);
    expect(answer.headers.get('content-security-policy')).toContain("'nonce-");
  }
});
