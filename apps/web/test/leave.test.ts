import { beforeEach, expect, test, vi } from 'vitest';

import type { Call } from '../src/api/call.ts';
import type { Auth } from '../src/auth/session.ts';
import { leave, tidy } from '../src/leave.ts';
import { forgetCopy } from '../src/offline/copy.ts';
import { dropDevice, stopPush } from '../src/offline/push.ts';
import { readUnsent, sendNow } from '../src/offline/waiting.ts';
import { choose } from '../src/parts/ask.tsx';
import { pretendBrowser } from './browser.ts';
import { saleOf } from './parts/examples.ts';

vi.mock(import('../src/offline/copy.ts'));
vi.mock(import('../src/offline/push.ts'));
vi.mock(import('../src/offline/waiting.ts'));
vi.mock(import('../src/parts/ask.tsx'));

/** What happened, in its order. */
let did: string[] = [];
const does =
  (what: string): (() => Promise<void>) =>
  async () => {
    did.push(what);
  };
beforeEach(() => {
  did = [];
  vi.mocked(dropDevice).mockReset().mockImplementation(does('take the phone off the list'));
  vi.mocked(stopPush).mockReset().mockImplementation(does('stop the news'));
  vi.mocked(forgetCopy).mockReset().mockImplementation(does('empty the copy'));
  vi.mocked(sendNow).mockReset().mockImplementation(does('send'));
  vi.mocked(readUnsent).mockReset().mockResolvedValue([]);
  vi.mocked(choose).mockReset();
  return () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
});

function setUp(endSession: Auth['endSession'] = async (scope) => void did.push(`end ${scope}`)) {
  const auth = {
    read: () => ({ userId: 'sam' }),
    endSession,
    forget: () => void did.push('forget'),
  } as unknown as Auth; // leave() uses no more of it
  return (scope?: 'local' | 'global') => leave({ auth, call: vi.fn<Call>() }, scope);
}
const offline = async () => {
  throw new Error('No connection');
};

test('the phone goes off the list while the person is still signed in', async () => {
  await expect(setUp()()).resolves.toBe(true);
  expect(did).toEqual(['take the phone off the list', 'end local', 'forget']);
});

test('without a connection somebody can still sign out on this phone', async () => {
  vi.useFakeTimers();
  vi.mocked(dropDevice).mockReturnValue(new Promise(() => {})); // no answer at all
  const left = setUp(offline)();
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(left).resolves.toBe(true);
  expect(did).toEqual(['forget']);
});

test('"Sign out on all my phones" says so when it did not work, and the person stays', async () => {
  await expect(setUp(offline)('global')).rejects.toThrow('No connection');
  expect(did).not.toContain('forget');

  vi.useFakeTimers();
  const slow = setUp(() => new Promise(() => {}))('global').catch(String);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(slow).resolves.toContain('Too slow');
  expect(did).not.toContain('forget');
});

test('asks first when something waits, and again when it could not be sent', async () => {
  const waits = [saleOf('sam', 1), saleOf('sam', 2)];
  vi.mocked(readUnsent).mockResolvedValue(waits);
  vi.mocked(choose).mockResolvedValueOnce('stay');
  await expect(setUp()()).resolves.toBe(false);
  vi.mocked(choose).mockResolvedValueOnce(undefined); // closed
  await expect(setUp()()).resolves.toBe(false);
  expect(did).toEqual([]);

  vi.mocked(readUnsent).mockResolvedValueOnce(waits).mockResolvedValueOnce(waits.slice(1));
  vi.mocked(choose).mockResolvedValueOnce('send').mockResolvedValueOnce('keep');
  await expect(setUp()()).resolves.toBe(true);
  expect(did[0]).toBe('send');
  expect(did.at(-1)).toBe('forget');
  expect(vi.mocked(choose).mock.calls.map(([{ title }]) => title)).toEqual([
    '2 sales are not sent yet.',
    '2 sales are not sent yet.',
    '2 sales are not sent yet.',
    '1 sale is not sent yet.',
  ]);
});

test('without a connection nobody is asked to send something now', async () => {
  vi.stubGlobal('navigator', { onLine: false });
  vi.mocked(readUnsent).mockResolvedValue([saleOf('sam', 1)]);
  await setUp()();
  const [question] = vi.mocked(choose).mock.calls[0] ?? [];
  expect(question?.options.map(({ value }) => value)).toEqual(['keep', 'stay']);
});

const KEPT = {
  owner: 'sam',
  settings: '{}',
  'phone:show': '"dallas"',
  'u:sam:draft': '"$380"',
  'u:kim:shop': '"s"',
};

test('nothing of the person before is left, and what belongs to the phone stays', async () => {
  const kept = pretendBrowser(KEPT);
  await tidy('sam');
  expect(kept).toEqual(KEPT);
  expect(did).toEqual([]);
  await tidy('kim');
  expect(Object.keys(kept).toSorted()).toEqual(['owner', 'phone:show', 'settings', 'u:kim:shop']);
  expect(kept['owner']).toBe('kim');
  expect(did).toEqual(['stop the news', 'empty the copy']);
  await tidy(undefined);
  expect(Object.keys(kept).toSorted()).toEqual(['phone:show', 'settings']);
});

test('what could not be deleted is deleted at the next start', async () => {
  const kept = pretendBrowser(KEPT);
  vi.mocked(forgetCopy).mockRejectedValueOnce(new Error('Another tab has it open'));
  await tidy(undefined);
  expect(kept['owner']).toBe('sam');
  expect(kept['u:sam:draft']).toBeUndefined();

  vi.useFakeTimers();
  vi.mocked(forgetCopy).mockReturnValueOnce(new Promise(() => {}));
  const start = tidy('kim');
  await vi.advanceTimersByTimeAsync(5_000); // the app does not wait for it for ever
  await start;
  expect(kept['owner']).toBe('sam');

  await tidy('kim');
  expect(kept['owner']).toBe('kim');
});
