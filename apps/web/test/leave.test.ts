import { beforeEach, expect, test, vi } from 'vitest';

import { ApiError, type Call, createCall } from '../src/api/call.ts';
import type { Auth } from '../src/auth/session.ts';
import { leave } from '../src/leave.ts';
import { forgetCopy } from '../src/offline/copy.ts';
import { dropDevice, stopPush } from '../src/offline/push.ts';
import { readUnsent, sendNow } from '../src/offline/waiting.ts';
import { choose } from '../src/parts/ask.tsx';
import { tidy } from '../src/tidy.ts';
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
    vi.restoreAllMocks();
    vi.useRealTimers();
  };
});

function setUp({
  endSession = does('end this sign-in'),
  call = does('end all') as Call, // it is only asked for this
}: { endSession?: Auth['endSession']; call?: Call } = {}) {
  let isIn = true;
  const auth = {
    read: () => (isIn ? { userId: 'sam' } : undefined),
    endSession,
    forget: () => void did.push('forget'),
  } as unknown as Auth; // leave() uses no more of it
  return {
    leave: (scope?: 'local' | 'global') => leave({ auth, call }, scope),
    end: () => (isIn = false),
  };
}
const offline = async () => {
  throw new Error('No connection');
};

test('the phone goes off the list while the person is still signed in', async () => {
  await expect(setUp().leave()).resolves.toBe(true);
  expect(did).toEqual(['take the phone off the list', 'end this sign-in', 'forget']);
});

test('without a connection somebody can still sign out on this phone', async () => {
  vi.useFakeTimers();
  vi.mocked(dropDevice).mockReturnValue(new Promise(() => {})); // no answer at all
  const left = setUp({ endSession: offline }).leave();
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(left).resolves.toBe(true);
  expect(did).toEqual(['forget']);
});

test('"Sign out on all my phones" asks the API, which ends all of them and their news', async () => {
  await expect(setUp().leave('global')).resolves.toBe(true);
  expect(did).toEqual(['end all', 'forget']);
});

test('"Sign out on all my phones" says so when it did not work, and the person stays', async () => {
  const ROUTE = 'POST /v1/me/sign-out';
  vi.stubGlobal('navigator', { onLine: false });
  const call = async () => {
    throw new ApiError(ROUTE, 0);
  };
  await expect(setUp({ call }).leave('global')).rejects.toMatchObject({ code: 'offline' });

  const stop = new AbortController();
  const limit = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stop.signal);
  const isSilent = () =>
    new Promise<never>((_, reject) => {
      stop.signal.addEventListener('abort', () => reject(new Error('Too slow')));
    });
  const slow = setUp({ call: isSilent }).leave('global').catch(String);
  await vi.waitFor(() => expect(limit).toHaveBeenCalled());
  stop.abort();
  await expect(slow).resolves.toContain('Too slow');
  expect(did).not.toContain('forget');
});

test('"Sign out on all my phones" goes out again after the time that the API wants, also when that is long', async () => {
  vi.useFakeTimers();
  // It has a clock of its own, which the test cannot move.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const limit = new AbortController();
    setTimeout(() => limit.abort(), ms);
    return limit.signal;
  });
  const sentAt: number[] = [];
  const start = Date.now();
  vi.stubGlobal('fetch', async (_url: URL, { signal }: RequestInit) => {
    signal?.throwIfAborted();
    sentAt.push(Date.now() - start);
    const error = { code: 'too_many_requests', message: 'Too many', requestId: 'r' };
    return sentAt.length === 1
      ? Response.json({ error }, { status: 429, headers: { 'retry-after': '30' } })
      : new Response(null, { status: 204 });
  });
  const call = createCall({ apiUrl: 'https://api.example.com', token: async () => 'token' });
  const left = setUp({ call }).leave('global');
  await vi.advanceTimersByTimeAsync(31_000);
  await expect(left).resolves.toBe(true);
  expect(sentAt).toEqual([0, 30_000]);
  expect(did).toEqual(['forget']);
});

test('"Sign out on all my phones" has worked when the next try finds the sign-in over', async () => {
  vi.useFakeTimers();
  let tries = 0;
  const { leave: leaveAll, end } = setUp({
    call: async () => {
      tries += 1;
      if (tries === 1) throw new ApiError('POST /v1/me/sign-out', 0); // the answer got lost
      end(); // as call() does when the API refuses the token and there is no new one
      throw new ApiError('POST /v1/me/sign-out', 401, { code: 'sign_in_required' });
    },
  });
  const left = leaveAll('global');
  await vi.advanceTimersByTimeAsync(2_000);
  await expect(left).resolves.toBe(true);
  expect(did).toContain('forget');
});

test('asks first when something waits, and again when it could not be sent', async () => {
  const waits = [saleOf('sam', 1), saleOf('sam', 2)];
  vi.mocked(readUnsent).mockResolvedValue(waits);
  vi.mocked(choose).mockResolvedValueOnce('stay');
  await expect(setUp().leave()).resolves.toBe(false);
  vi.mocked(choose).mockResolvedValueOnce(undefined); // closed
  await expect(setUp().leave()).resolves.toBe(false);
  expect(did).toEqual([]);

  vi.mocked(readUnsent).mockResolvedValueOnce(waits).mockResolvedValueOnce(waits.slice(1));
  vi.mocked(choose).mockResolvedValueOnce('send').mockResolvedValueOnce('keep');
  await expect(setUp().leave()).resolves.toBe(true);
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
  await setUp().leave();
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

test('the next start as oneself takes everything of the test world away, and nothing else', async () => {
  const own = { ...KEPT, session: '{"userId":"sam"}', 'phone:ahead': '5' };
  const kept = pretendBrowser({
    ...own,
    'testing-owner': 'b',
    'testing-settings': '{}',
    'testing-phone:show': '"test"',
    'testing-u:b:draft': '"$12"',
  });
  const tab = pretendBrowser({ 'testing-passed-on': 'PSA 1', microsoft: 'x' });
  vi.stubGlobal('localStorage', kept);
  vi.stubGlobal('sessionStorage', tab);
  const deleted: string[] = [];
  vi.stubGlobal('indexedDB', {
    deleteDatabase: (name: string) => {
      deleted.push(name);
      const request: { onsuccess?: () => void } = {};
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  await tidy('sam');
  expect(kept).toEqual(own);
  expect(tab).toEqual({ microsoft: 'x' });
  expect(deleted.toSorted()).toEqual(['testing-copy', 'testing-waiting']);
  expect(did).toEqual([]);
  deleted.length = 0;
  await tidy('sam');
  expect(deleted).toEqual([]);
});

test('the app opens without the file that takes the test world away', async () => {
  const kept = pretendBrowser({ 'testing-owner': 'b', testing: '{}', owner: 'sam' });
  vi.resetModules();
  vi.doMock('../src/offline/room.ts', () => {
    throw new Error('No connection');
  });
  const { tidy: tidyAlone } = await import('../src/tidy.ts');
  await expect(tidyAlone('sam')).resolves.toBe(true);
  expect(kept['testing-owner']).toBe('b'); // the next start tries again
  vi.doUnmock('../src/offline/room.ts');
});

test('while testing only the room is tidied, and the phone stays on the real news', async () => {
  const own = { ...KEPT, session: '{"userId":"sam"}' };
  const testing = JSON.stringify({
    by: 'sam',
    side: 'seller',
    buyer: 'b',
    seller: 's',
    since: Date.now(),
  });
  const kept = pretendBrowser({
    ...own,
    testing,
    'testing-owner': 'b',
    'testing-u:b:draft': '"$12"',
    'testing-u:s:draft': '"$13"',
  });
  vi.stubGlobal('location', { hash: '' });
  vi.resetModules();
  const { tidy: tidyRoom } = await import('../src/tidy.ts');
  await tidyRoom('s');
  expect(kept).toEqual({ ...own, testing, 'testing-owner': 's', 'testing-u:s:draft': '"$13"' });
  expect(did).toContain('empty the copy');
});
