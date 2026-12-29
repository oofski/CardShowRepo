import { once } from 'node:events';
import { type AddressInfo, connect } from 'node:net';

import type { ClientAddress } from '@app/config';
import { afterEach, describe, expect, it } from 'vitest';

import type { AppDependencies } from '../src/app.ts';
import type { Count } from '../src/limits.ts';
import { buildBareApp } from './bare-app.ts';
import { LOCAL } from './test-api.ts';

let bare: Awaited<ReturnType<typeof buildBareApp>>;
afterEach(() => bare.app.close());

/** Every network may ask twice in a minute. */
const limits = { ...LOCAL.limits, address: [{ max: 2, seconds: 60 }] };
const start = async (clientAddress: ClientAddress, more: Partial<AppDependencies> = {}) => {
  bare = await buildBareApp({ limits, isLocal: false, clientAddress, ...more });
};
/** The status of a request that needs a sign-in and has none: 401, or 429 when it was too often. */
async function ask(remoteAddress: string, headers: Record<string, string> = {}): Promise<number> {
  return (await bare.app.inject({ url: '/v1/me', remoteAddress, headers })).statusCode;
}
async function askAll(requests: [string, Record<string, string>?][]): Promise<number[]> {
  const statuses = [];
  for (const [address, headers] of requests) statuses.push(await ask(address, headers));
  return statuses;
}
const forwarded = (text: string) => ({ 'x-forwarded-for': text });
/** How many lines say that the setting is wrong. */
const complaints = () => bare.logs().match(/CLIENT_ADDRESS does not fit this host/g)?.length ?? 0;

describe('with nobody between us and the caller', () => {
  it('takes no notice of what the caller says about their address', async () => {
    await start({ from: 'socket' });
    const names = ['198.51.100.1', '198.51.100.2', '198.51.100.3'];
    const requests = names.map((name): [string, Record<string, string>] => [
      '203.0.113.7',
      { ...forwarded(name), 'x-real-ip': name, 'fly-client-ip': name, forwarded: `for=${name}` },
    ]);
    expect(await askAll(requests)).toEqual([401, 401, 429]);
    expect(await ask('198.51.100.3')).toBe(401);
  });
});

describe('behind the proxies of a host', () => {
  const behind: ClientAddress = { from: 'forwarded', trusted: ['uniquelocal', '192.0.2.0/24'] };

  it('reads x-forwarded-for only as far as they have written it', async () => {
    await start(behind);
    expect(
      await askAll([
        ['10.0.0.1', forwarded('203.0.113.7')],
        ['10.0.0.2', forwarded('203.0.113.7')], // another proxy, the same caller
        ['10.0.0.1', forwarded('198.51.100.9, 203.0.113.7')], // made up in front of it
        ['10.0.0.1', forwarded('203.0.113.7, 192.0.2.5')], // through two proxies
        ['10.0.0.1', forwarded('198.51.100.9')],
        // Somebody who has found the way around the proxy is counted by what we see ourselves.
        ['203.0.113.7', forwarded('198.51.100.1')],
        ['203.0.113.8', forwarded('198.51.100.1')],
      ]),
    ).toEqual([401, 401, 429, 429, 401, 429, 401]);
    expect(complaints()).toBe(0);
  });

  it('counts by the socket when the proxy writes something else than an address', async () => {
    await start(behind);
    // With the port each connection would be somebody new.
    expect(
      await askAll([
        ['10.0.0.1', forwarded('203.0.113.7:4001')],
        ['10.0.0.1', forwarded('203.0.113.7:4002')],
        ['10.0.0.1', forwarded('unknown')],
        ['10.0.0.2', forwarded('unknown')],
      ]),
    ).toEqual([401, 401, 429, 401]);
    expect([complaints(), bare.reportError.mock.calls.length]).toEqual([1, 1]);
  });
});

describe('with a header that the host writes', () => {
  const header = { from: 'header', name: 'fly-client-ip' } as const;

  it('counts by the address in it', async () => {
    await start(header);
    const from = (address: string) => ({ 'fly-client-ip': address });
    expect(
      await askAll([
        ['10.0.0.1', from('203.0.113.7')],
        ['10.0.0.2', { ...from('203.0.113.7'), ...forwarded('198.51.100.1') }],
        ['10.0.0.1', from('203.0.113.7')],
        ['10.0.0.1', from('2001:db8::1')],
        ['10.0.0.1', from('2001:db8::2')],
        ['10.0.0.1', from('2001:db8::3')],
      ]),
    ).toEqual([401, 401, 429, 401, 401, 429]);
    expect(complaints()).toBe(0);
  });

  it('never lets a request pass uncounted because the header is missing or nonsense', async () => {
    await start(header);
    expect(
      await askAll([
        ['203.0.113.7'],
        ['203.0.113.7', { 'fly-client-ip': 'nonsense' }],
        ['203.0.113.7', { 'fly-client-ip': '198.51.100.1, 198.51.100.2' }],
        ['203.0.113.7', { 'fly-client-ip': '' }],
        ['10.0.0.1'],
        ['10.0.0.1'],
        ['10.0.0.1'],
      ]),
    ).toEqual([401, 401, 429, 429, 401, 401, 429]);
    expect([complaints(), bare.reportError.mock.calls.length]).toEqual([1, 1]);
  });
});

describe('when everybody seems to come from a machine of the host', () => {
  it('counts nobody, and says so once', async () => {
    await start({ from: 'socket' });
    const inside = [
      '10.1.2.3',
      '10.1.2.3',
      '10.1.2.3',
      '::ffff:172.16.0.9',
      'fd00::1',
      '127.0.0.1',
    ];
    expect(await askAll(inside.map((address) => [address]))).toEqual(inside.map(() => 401));
    expect(await askAll([['203.0.113.7'], ['203.0.113.7'], ['203.0.113.7']])).toEqual([
      401, 401, 429,
    ]);
    expect(complaints()).toBe(1);
    expect(bare.reportError.mock.calls).toEqual([
      [expect.objectContaining({ name: 'ClientAddressWrong' }), {}],
    ]);
  });

  it.each<ClientAddress>([
    { from: 'socket' },
    { from: 'forwarded', trusted: ['uniquelocal'] },
    { from: 'header', name: 'fly-client-ip' },
  ])('is right for our web server, and only for that: $from', async (setting) => {
    await start(setting);
    const from = (address: string, name: string): [string, Record<string, string>] => [
      address,
      { ...forwarded(address), 'fly-client-ip': address, 'user-agent': name },
    ];
    const web = from('10.1.2.3', 'card-show-web');
    // It is not counted, like every machine next to us.
    expect(await askAll([web, web, web])).toEqual([401, 401, 401]);
    // A stranger who calls themselves like it counts like all others.
    const stranger = from('203.0.113.7', 'card-show-web');
    expect(await askAll([stranger, stranger, stranger])).toEqual([401, 401, 429]);
    expect([complaints(), bare.reportError.mock.calls.length]).toEqual([0, 0]);
    // And it has not used up the one alarm.
    expect(await askAll([from('10.1.2.3', 'Mozilla/5.0 card-show-web')])).toEqual([401]);
    expect([complaints(), bare.reportError.mock.calls.length]).toEqual([1, 1]);
  });

  it('is right on the machine of a developer', async () => {
    await start({ from: 'socket' }, { isLocal: true });
    expect(await askAll([['127.0.0.1'], ['127.0.0.1'], ['127.0.0.1']])).toEqual([401, 401, 429]);
    expect([complaints(), bare.reportError.mock.calls.length]).toEqual([0, 0]);
  });
});

it('counts whoever hangs up at once, when there is no address any more', async () => {
  const counted: string[] = [];
  const take = (counts: readonly Count[]) => {
    counted.push(...counts.map(({ key }) => key));
    return 0;
  };
  await start({ from: 'header', name: 'fly-client-ip' }, { limiter: { take } });
  await bare.app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = bare.app.server.address() as AddressInfo;
  for (let n = 0; n < 20; n += 1) {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
    socket.write('GET /v1/me HTTP/1.1\r\nhost: x\r\nfly-client-ip: 203.0.113.7\r\n\r\n', () =>
      socket.resetAndDestroy(),
    );
  }
  await expect.poll(() => counted).toHaveLength(20);
  expect(counted).toContain('from nowhere'); // otherwise this test has tried nothing
});

it('never writes an address to a log or a report', async () => {
  await start({ from: 'header', name: 'fly-client-ip' });
  bare.app.get('/broken', () => Promise.reject(new Error('broken')));
  const secret = '203.0.113.77';
  await askAll([
    [secret],
    [secret, { 'fly-client-ip': secret, ...forwarded(secret) }],
    [secret, { 'fly-client-ip': '10.99.88.77' }],
    [secret, { 'fly-client-ip': `${secret}:80` }],
  ]);
  await bare.app.inject({ url: '/broken', remoteAddress: secret });
  expect(complaints()).toBe(2); // no address in the header, and one of a private network
  const reported = bare.reportError.mock.calls.map(([error, context]) => [String(error), context]);
  for (const text of [bare.logs(), JSON.stringify(reported)]) {
    expect(text).not.toContain('203.0.113');
    expect(text).not.toContain('10.99.88');
  }
});

it('never counts what the payment provider sends, which comes in bursts', async () => {
  await start({ from: 'socket' });
  const send = () =>
    bare.app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      remoteAddress: '203.0.113.7',
      headers: { 'content-type': 'application/json', 'stripe-signature': 'wrong' },
      payload: '{}',
    });
  const answers = await Promise.all(Array.from({ length: 20 }, send));
  expect(answers.map(({ statusCode }) => statusCode)).toEqual(Array(20).fill(400));
  expect(await ask('203.0.113.7')).toBe(401);
});
