import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { calm } from '../src/index.ts';

let report: ReturnType<typeof vi.fn<(error: unknown, context: object) => void>>;
let calmly: (error: unknown, context: object) => void;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  report = vi.fn<(error: unknown, context: object) => void>();
  calmly = calm(report);
});
afterEach(() => vi.useRealTimers());

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const failure = (name: string, code?: string, cause?: Error) =>
  Object.assign(new Error(`${Math.random()}`, { cause }), { name, code });

it('reports 10 of 100 equal errors, and passes on what belongs to them', () => {
  for (let i = 0; i < 100; i += 1) calmly(failure('ProviderUnavailableError'), { requestId: i });
  expect(report).toHaveBeenCalledTimes(10);
  expect(report).toHaveBeenNthCalledWith(10, expect.any(Error), { requestId: 9 });
});

it('reports one a minute while it goes on: 21 in 11 minutes, and not 6,600', () => {
  for (let i = 0; i < 6_600; i += 1) {
    calmly(failure('ProviderUnavailableError'), {});
    pass(100);
  }
  expect(report.mock.calls.length).toBeGreaterThanOrEqual(20);
  expect(report.mock.calls.length).toBeLessThanOrEqual(21);
});

it('begins again when it was quiet for a while', () => {
  const flood = () => {
    for (let i = 0; i < 50; i += 1) calmly(failure('Error', '55P03'), {});
  };
  flood();
  pass(3 * MINUTE);
  flood();
  expect(report).toHaveBeenCalledTimes(10 + 3);
  pass(24 * 60 * MINUTE);
  flood();
  expect(report).toHaveBeenCalledTimes(10 + 3 + 10);
});

it('counts another name, another code or another cause for itself', () => {
  const kinds = [
    () => failure('Error'),
    () => failure('TypeError'),
    () => failure('Error', '55P03'),
    () => failure('Error', undefined, failure('error', '55P03')), // as drizzle wraps it
    () => failure('Error', undefined, failure('error', '57014')),
    () => 'not an error',
  ];
  for (let i = 0; i < 30; i += 1) for (const make of kinds) calmly(make(), {});
  expect(report).toHaveBeenCalledTimes(kinds.length * 10);
});

it('counts for each place that uses it', () => {
  const other = calm(report);
  for (let i = 0; i < 30; i += 1) for (const one of [calmly, other]) one(failure('Error'), {});
  expect(report).toHaveBeenCalledTimes(20);
});
