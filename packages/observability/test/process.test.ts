import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

interface SentEvent {
  timestamp: number;
  fingerprint?: string[];
  exception: { values: { type: string }[] };
}

const fixture = fileURLToPath(new URL('./process-fixture.ts', import.meta.url));

let sentry: Server;
let dsn: string;
let reports: string[] = [];

beforeAll(async () => {
  sentry = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const isZipped = req.headers['content-encoding'] === 'gzip';
      reports.push((isZipped ? gunzipSync(body) : body).toString());
      res.end('{}');
    });
  });
  sentry.listen(0, '127.0.0.1');
  await once(sentry, 'listening');
  dsn = `http://key@127.0.0.1:${(sentry.address() as AddressInfo).port}/1`;
});
beforeEach(() => {
  reports = [];
});
afterAll(() => {
  sentry.close();
});

async function run(action: string, env: Record<string, string> = { FIXTURE_DSN: dsn }) {
  const child = spawn(process.execPath, [fixture, action], {
    env: { PATH: process.env['PATH'], ...env },
  });
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const [exitCode] = (await once(child, 'close')) as [number | null];
  return { exitCode, output };
}

describe('a process that fails', () => {
  it.each(['throw', 'reject'])('logs, reports and exits with 1 on: %s', async (action) => {
    const { exitCode, output } = await run(action);
    expect(exitCode).toBe(1);
    expect(output).toContain('"msg":"fatal error"');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain('"level":"fatal"');
    expect(output + reports[0]).not.toContain('SECRET');
  });

  it('still logs and exits with 1 when error reporting is off', async () => {
    const { exitCode, output } = await run('throw', { SENTRY_DSN: dsn });
    expect(exitCode).toBe(1);
    expect(output).toContain('"msg":"fatal error"');
    expect(reports).toHaveLength(0);
  });
});

describe('a process that is told to stop', () => {
  it('sends the reports that are waiting, then exits with 0', async () => {
    const { exitCode, output } = await run('report');
    expect(exitCode).toBe(0);
    expect(output).toContain('"msg":"shutdown complete"');
    expect(reports).toHaveLength(1);
  });

  it('puts ids and facts in a report, and no values', async () => {
    await run('report');
    const [report = ''] = reports;
    expect(report).not.toContain('SECRET');
    expect(report).toContain('"requestId":"request-1"');
    expect(report).toContain('"route":"/items/:id"');
    expect(report).toContain('"service":"worker"');
    expect(report).toContain('"release":"abc123"');
    expect(report).toContain('"code":"23505"');
    expect(report).toContain('process-fixture.ts');
  });

  it('makes a new problem of each alarm on each day, and leaves other errors to Sentry', async () => {
    // Somewhere on earth it is always another day than in UTC.
    const TZ = new Date().getUTCHours() < 12 ? 'Etc/GMT+12' : 'Etc/GMT-14';
    await run('alarms', { FIXTURE_DSN: dsn, TZ });
    // An envelope: a line about the whole, one about the event, and the event.
    const events = reports.map((report) => JSON.parse(report.split('\n')[2] ?? '') as SentEvent);
    const sent = events.map((event) => [event.exception.values[0]?.type, event.fingerprint]);
    const day = new Date((events[0]?.timestamp ?? 0) * 1_000).toISOString().slice(0, 10);
    expect(sent).toHaveLength(8);
    expect(Object.fromEntries(sent)).toEqual({
      MoneyAlarm: ['MoneyAlarm', 'refunds.2', day],
      AdminAlarm: ['AdminAlarm', 'reports.4', day],
      BankCaseAlarm: ['BankCaseAlarm', 'unknown_status', day],
      PlanProblem: ['PlanProblem', 'unknown_price.sub_1', day],
      PhotoProcessNotLocked: ['PhotoProcessNotLocked', 'no_landlock', day],
      SaleProblem: ['SaleProblem', '', day], // the code is not a word, so it stays here
      WaitlistFull: ['WaitlistFull', '', day],
      TypeError: undefined,
    });
    expect(reports.join('')).not.toContain('SECRET');
  });

  it('exits with 1 when stopping fails', async () => {
    const { exitCode, output } = await run('stop fails');
    expect(exitCode).toBe(1);
    expect(output + reports.join('')).not.toContain('SECRET');
    expect(reports).toHaveLength(1);
  });

  it('exits with 1 when stopping takes too long', async () => {
    const { exitCode, output } = await run('stop hangs');
    expect(exitCode).toBe(1);
    expect(output).toContain('shutdown took too long');
  });
});
