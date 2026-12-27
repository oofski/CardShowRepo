import { cpus, totalmem } from 'node:os';

import type { Sample } from './client.ts';
import type { Played } from './play.ts';
import type { Step } from './targets.ts';

const say = (text: string) => process.stdout.write(`${text}\n`);

function percentile(samples: readonly Sample[], part: number): number {
  const sorted = samples.map(({ ms }) => ms).toSorted((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0);
}

const isSearch = ({ route }: Sample) => /^GET \/(?:listings|cards)(?:\?|$)/.test(route);

export function summarize({ samples, seconds, apis, databaseCpuMs, lost }: Played) {
  const has = (...statuses: number[]) => samples.filter(({ status }) => statuses.includes(status));
  return {
    perSecond: Math.round(samples.length / seconds),
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    searchP99: percentile(samples.filter(isSearch), 0.99),
    unavailable: has(503),
    /** Neither is an answer that people may get. */
    failed: samples.filter(({ status }) => status >= 500 && status !== 503),
    refused: has(429),
    lost,
    apiMemoryMb: Math.round(Math.max(...apis.map(({ memoryMb }) => memoryMb))),
    apiLoopP99: Math.round(Math.max(...apis.map(({ loopP99 }) => loopP99))),
    apiCores: apis.reduce((sum, { cpuMs }) => sum + cpuMs, 0) / seconds / 1_000,
    databaseCores: databaseCpuMs && databaseCpuMs / seconds / 1_000,
  };
}

/** Every target that was missed, in words. */
export function findMisses({ targets }: Step, played: Played): string[] {
  const { p95, searchP99, unavailable, failed, refused, lost } = summarize(played);
  const share = unavailable.length / played.samples.length;
  const reports = [...played.apis, ...played.workers].flatMap((health) => health.reports);
  const misses: [boolean, string][] = [
    [p95 > targets.p95, `95 of 100 answers took up to ${p95} ms, and not ${targets.p95}`],
    [
      targets.searchP99 !== undefined && searchP99 > targets.searchP99,
      `99 of 100 searches took up to ${searchP99} ms, and not ${targets.searchP99}`,
    ],
    [failed.length > 0, `${failed.length} errors of ours: ${countRoutes(failed)}`],
    [refused.length > 0, `${refused.length} times a limit was too low: ${countRoutes(refused)}`],
    [lost.length > 0, `${lost.length} requests got no answer: ${[...new Set(lost)].join(', ')}`],
    [
      share > targets.unavailable,
      `${unavailable.length} answers were 503: ${countRoutes(unavailable)}`,
    ],
    [
      !targets.refusesWrites && unavailable.some(({ route }) => !route.startsWith('GET')),
      `Somebody could not write: ${countRoutes(unavailable.filter(({ route }) => !route.startsWith('GET')))}`,
    ],
    [
      reports.length > 0,
      `Errors that a person would have got: ${[...new Set(reports)].join(', ')}`,
    ],
  ];
  return [...misses.filter(([isMissed]) => isMissed).map(([, text]) => text), ...played.mistakes];
}

function countRoutes(samples: readonly Sample[]): string {
  const counts = Object.entries(Object.groupBy(samples, ({ route }) => route));
  return counts.map(([route, list]) => `${list?.length} x ${route}`).join(', ');
}

/** For whoever wants to know what was slow. */
export function printDetails(played: Played): void {
  const { samples, statements, workers, driverLoopP99 } = played;
  const routes = Object.entries(Object.groupBy(samples, ({ route }) => route))
    .map(([route, list = []]) => ({
      route,
      count: list.length,
      p50: percentile(list, 0.5),
      p95: percentile(list, 0.95),
      longest: percentile(list, 1),
      refused: list.filter(({ status }) => status >= 400 || status === 0).map(codeOf),
    }))
    .toSorted((a, b) => b.p95 - a.p95);
  say('\n  count    p50    p95  longest  route, in milliseconds');
  for (const { route, count, p50, p95, longest, refused } of routes) {
    const numbers = [count, p50, p95].map((number) => String(number).padStart(7)).join('');
    const codes = [...new Set(refused)].map((code) => {
      return `${refused.filter((one) => one === code).length} x ${code}`;
    });
    say(`${numbers}  ${String(longest).padStart(7)}  ${[route, ...codes].join(', ')}`);
  }
  for (const { ms, calls, blocks, query } of statements) {
    const [each, read] = [(ms / calls).toFixed(1), Math.round(blocks / calls)];
    const text = query.replaceAll(/\s+/g, ' ').slice(0, 120);
    say(`  ${Math.round(ms)} ms in ${calls} calls, each ${each} ms and ${read} blocks: ${text}`);
  }
  const workerMb = Math.round(Math.max(...workers.map(({ memoryMb }) => memoryMb)));
  say(
    `  An API was up to ${summarize(played).apiLoopP99} ms late because it was busy, and this test up to ` +
      `${Math.round(driverLoopP99)} ms. A worker had ${workerMb} MB.`,
  );
}
const codeOf = ({ status, code }: Sample) => code ?? (status === 0 ? 'no answer' : String(status));

/** A table for docs/PROGRESS.md. */
export function printTable(results: readonly { name: string; step: Step; played: Played }[]): void {
  const [cpu] = cpus();
  const gigabytes = Math.round(totalmem() / 1e9);
  say(
    `\n${new Date().toISOString().slice(0, 10)}, ${cpus().length} x ${cpu?.model}, ${gigabytes} GB for everything:\n`,
  );
  say(
    '| | People do | Requests a second | Half | 95 of 100 | 99 of 100 searches | 503 | API | Database | Result |',
  );
  say('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const { name, step, played } of results) {
    const one = summarize(played);
    const cells = [
      name,
      `${step.actionsPerSecond} things a second`,
      one.perSecond,
      `${one.p50} ms`,
      `${one.p95} ms`,
      `${one.searchP99} ms`,
      one.unavailable.length,
      `${step.apis} with ${one.apiCores.toFixed(1)} cores and ${one.apiMemoryMb} MB`,
      one.databaseCores === undefined ? '' : `${one.databaseCores.toFixed(1)} cores`,
      findMisses(step, played).length === 0 ? 'all targets met' : 'missed',
    ];
    say(`| ${cells.join(' | ')} |`);
  }
}
