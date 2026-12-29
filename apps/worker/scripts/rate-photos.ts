/**
 * Tries real photos of slabs in the same way as the worker: which were cut out, which would ask for the corners, and
 * which numbers were read wrong. It needs no server and no key. The photos and the result stay outside of the
 * repository. How to call it and what list.csv is: docs/RUNBOOK.md, "Try real photos of slabs".
 */
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';

import {
  cleanCertNumber,
  DEFAULT_STUDIO_SETTINGS,
  type Grader,
  GRADERS,
  isSameNumber,
  type PhotoChecks,
  type SlabNumber,
} from '@app/domain';

import { BadPhotoError, decodePhoto } from '../src/photos/decode.ts';
import { encode, MOST_BYTES } from '../src/photos/encode.ts';
import { runPictures } from '../src/photos/run.ts';
import { findSlab } from '../src/photos/slab/find-slab.ts';

/** As in process.ts. */
const TIMEOUT_MS = 20_000;
/** As in pictures.ts: the corners are in pixels of the photo in this size. */
const ORIGINAL_SIDE = 2_400;
/** Of a photo on the sheet. */
const SHEET_SIDE = 1_200;

/** What list.csv says about a photo. */
interface Known {
  file: string;
  grader: Grader | 'raw' | null;
  /** Empty when nobody has said the number. With a number and no grader it can be that of several graders. */
  numbers: SlabNumber[];
  side: string;
}

interface Rated {
  known: Known;
  /** Why the photo could not be read. Nothing but the time is known then. */
  problem: string | null;
  checks: Omit<PhotoChecks, 'numbers'> | null;
  doubts: readonly string[];
  numbersRead: string[];
  /** null = there is nothing to compare. */
  isRight: boolean | null;
  ms: number;
  photo: { file: Buffer; width: number; height: number } | null;
  /** Only with an outline that is sure. */
  finished: Buffer | null;
}

function stop(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** Where a folder really is, also behind a link, and also when it is not there yet. */
async function realFolder(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const isMissing = error instanceof Error && 'code' in error && error.code === 'ENOENT';
    if (!isMissing || dirname(path) === path) throw error;
    return join(await realFolder(dirname(path)), basename(path));
  }
}

const cellsOf = (line: string): string[] =>
  Array.from(line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g), ([, quoted, bare = '']) =>
    (quoted?.replaceAll('""', '"') ?? bare).trim(),
  );

/** A mistake in the list would count as one of the finder, so nothing begins before the list is right. */
function readList(text: string, photos: readonly string[]): Map<string, Known> {
  const list = new Map<string, Known>();
  const mistakes: string[] = [];
  for (const [index, line] of text
    .replace(/^\uFEFF/, '')
    .split(/\r\n?|\n/)
    .entries()) {
    const cells = cellsOf(line);
    const [file = '', graderText = '', number = '', side = ''] = cells;
    const isHeader = index === 0 && file.toLowerCase() === 'file';
    if (isHeader || cells.every((cell) => cell === '')) continue;
    const grader = readGrader(graderText);
    const numbers = numbersOf(grader, number);
    if (!photos.includes(file)) mistakes.push(`line ${index + 1}: there is no photo "${file}"`);
    else if (list.has(file)) mistakes.push(`line ${index + 1}: "${file}" is there twice`);
    else if (grader === undefined) {
      const all = [...GRADERS, 'raw'].join(', ');
      mistakes.push(`line ${index + 1}: "${graderText}" is not one of ${all}`);
    } else if (number !== '' && numbers.length === 0) {
      const of = grader ?? 'any grader';
      mistakes.push(`line ${index + 1}: "${number}" cannot be a number of ${of}`);
    } else if (!['front', 'back', ''].includes(side)) {
      mistakes.push(`line ${index + 1}: "${side}" is not front or back`);
    } else list.set(file, { file, grader, numbers, side });
  }
  if (mistakes.length > 0) stop(['Please correct list.csv first.', ...mistakes].join('\n'));
  return list;
}

/** null = nobody has said it. undefined = no such grader. */
function readGrader(text: string): Known['grader'] | undefined {
  if (text === '') return null;
  if (text.toLowerCase() === 'raw') return 'raw';
  return GRADERS.find((grader) => grader === text.toUpperCase());
}

function numbersOf(grader: Known['grader'] | undefined, text: string): SlabNumber[] {
  if (grader === 'raw') return [];
  return (grader ? [grader] : GRADERS).flatMap((one) => {
    const certNumber = cleanCertNumber(one, text);
    return certNumber === undefined ? [] : [{ grader: one, certNumber }];
  });
}

async function rate(folder: string, known: Known): Promise<Rated> {
  let start = performance.now();
  try {
    const file = await readFile(join(folder, known.file));
    const shape = known.grader === 'raw' ? 'card' : 'slab';
    const number = known.grader === null ? null : (known.numbers[0] ?? null);
    const slab = { shape, number, corners: null, settings: DEFAULT_STUDIO_SETTINGS } as const;
    const { signal } = new AbortController();
    start = performance.now();
    const { pictures, numbers } = await runPictures(
      { file, slab },
      { timeoutMs: TIMEOUT_MS, signal },
    );
    const ms = Math.round(performance.now() - start);

    // Only now, because a file that ends the process of its own would end this one too.
    const photo = await decodePhoto(file, ORIGINAL_SIDE);
    const isUnsure = pictures.checks?.cornerState === 'unsure';
    const found = isUnsure ? await findSlab(photo, shape) : undefined;
    const size = { width: SHEET_SIDE, height: SHEET_SIDE };
    const small = await encode(photo, { quality: 80, mostBytes: MOST_BYTES.large, size });
    const isSame = known.numbers.some((one) => numbers.some((read) => isSameNumber(one, read)));
    return {
      known,
      problem: null,
      checks: pictures.checks,
      doubts: found?.doubts ?? [],
      numbersRead: [...new Set(numbers.map((read) => read.number))],
      isRight: known.numbers.length === 0 || numbers.length === 0 ? null : isSame,
      ms,
      photo: { file: small.file, width: photo.width, height: photo.height },
      finished: pictures.checks?.cornerState === 'found' ? pictures.large : null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    return {
      known,
      problem: error instanceof BadPhotoError ? error.problem : message,
      checks: null,
      doubts: [],
      numbersRead: [],
      isRight: null,
      ms: Math.round(performance.now() - start),
      photo: null,
      finished: null,
    };
  }
}

const stateOf = ({ checks }: Rated) => checks?.cornerState;
const STATES = {
  set: 'sure',
  found: 'sure',
  unsure: 'asks for the corners',
  not_found: 'not found',
} as const;
const inWords = (one: Rated): string =>
  one.checks === null
    ? `could not be read: ${(one.problem ?? '').replaceAll('_', ' ')}`
    : STATES[one.checks.cornerState];

function csvOf(all: readonly Rated[]): string {
  const rounded = (value: number | null | undefined) =>
    value === null || value === undefined ? '' : String(Number(value.toFixed(3)));
  const rows = all.map((one) => {
    const { known, problem, checks, doubts, numbersRead, isRight, ms } = one;
    const measured = checks?.measured;
    return {
      file: known.file,
      grader: known.grader ?? '',
      side: known.side,
      state: stateOf(one) ?? '',
      doubts: doubts.join('; '),
      warnings: checks?.warnings.join('; ') ?? '',
      blur: rounded(measured?.blur),
      label_glare: rounded(measured?.labelGlare),
      card_glare: rounded(measured?.cardGlare),
      width: rounded(measured?.width),
      number_read: numbersRead.join('; '),
      right: isRight === null ? '' : isRight ? 'yes' : 'no',
      ms: String(ms),
      problem: problem ?? '',
    };
  });
  const quoted = (cell: string) =>
    /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return [Object.keys(rows[0] ?? {}), ...rows.map((row) => Object.values(row))]
    .map((cells) => `${cells.map(quoted).join(',')}\r\n`)
    .join('');
}

function tableOf(all: readonly Rated[]): string {
  const rows = [...GRADERS, 'raw' as const, null].flatMap((grader) => {
    const own = all.filter((one) => one.known.grader === grader);
    if (own.length === 0) return [];
    const count = (is: (one: Rated) => boolean) => String(own.filter(is).length);
    const numbers = [
      count((one) => one.isRight === true),
      count((one) => one.isRight === false),
      count((one) => one.checks !== null && one.numbersRead.length === 0),
    ];
    return [
      [
        grader ?? 'not said',
        String(own.length),
        count((one) => stateOf(one) === 'found'),
        count((one) => stateOf(one) === 'unsure'),
        count((one) => stateOf(one) === 'not_found'),
        ...(grader === 'raw' ? ['-', '-', '-'] : numbers), // a card without a case has none
      ],
    ];
  });
  const head = [
    'grader',
    'photos',
    'sure',
    'asked for the corners',
    'not found',
    'number right',
    'number wrong',
    'no number read',
  ];
  return [head, ...rows]
    .map((row) =>
      row
        .map((cell, at) => {
          const width = Math.max(head[at]?.length ?? 0, 8);
          return at === 0 ? cell.padEnd(width) : cell.padStart(width);
        })
        .join('  '),
    )
    .join('\n');
}

const escaped = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')
    .replaceAll('>', '&gt;');
const dataOf = (file: Buffer) => `data:image/webp;base64,${file.toString('base64')}`;

/** Wrong and doubtful ones come first. */
function rankOf(one: Rated): number {
  if (one.isRight === false) return 0;
  return { unsure: 1, not_found: 2, none: 3, found: 4, set: 4 }[stateOf(one) ?? 'none'];
}

function* sheetOf(all: readonly Rated[]): Generator<string> {
  yield `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Photos of slabs</title>
<style>
  * { box-sizing: border-box; margin: 0; }
  body { max-width: 76rem; margin: auto; padding: 1rem; font: 1rem/1.5 system-ui, sans-serif; color: #1c1c1a; background: #f3f2ee; }
  h1 { font-size: 1.5rem; }
  header { position: sticky; top: 0; z-index: 1; padding: .75rem 0; font-weight: 600; background: #f3f2ee; }
  article { margin-bottom: 1.5rem; padding: 1rem; border-radius: .75rem; background: #fff; }
  h2 { font-size: 1.125rem; overflow-wrap: anywhere; }
  .pair { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 24rem), 1fr)); gap: 1rem; margin-top: .75rem; }
  .pair > * { display: block; width: 100%; max-height: 70vh; object-fit: contain; object-position: left top; }
  polygon { fill: none; stroke: #ff1f8f; stroke-width: 2px; }
  label { display: inline-flex; align-items: center; gap: .5rem; min-height: 2.75rem; font-weight: 600; cursor: pointer; }
  input { width: 1.5rem; height: 1.5rem; accent-color: #c4161c; }
</style>
<h1>Photos of slabs</h1>
<p>The line is the outline that was found. Is it not on the edge of the slab, or is the finished picture crooked or cut off? Then tick "Wrong".</p>
<header><output></output></header>
`;
  for (const one of all.toSorted((a, b) => rankOf(a) - rankOf(b))) yield articleOf(one);
  yield `<script>
  const boxes = [...document.querySelectorAll('input')];
  const count = () => {
    const ticked = boxes.filter((box) => box.checked).length;
    document.querySelector('output').textContent = ticked + ' of ' + boxes.length + ' sure ones ticked as wrong';
  };
  addEventListener('change', count);
  count();
</script>
`;
}

function articleOf(one: Rated): string {
  const { known, checks, doubts, numbersRead, isRight, photo, finished } = one;
  const warnings = checks?.warnings.map((warning) => warning.replaceAll('_', ' ')) ?? [];
  const verdict = isRight === null ? '' : isRight ? ', the right one' : ', not the one in list.csv';
  const lines = [
    [known.grader, known.side, inWords(one)].filter(Boolean).join(', '),
    doubts.length > 0 && `Why: ${doubts.join(', ')}`,
    warnings.length > 0 && `Warnings: ${warnings.join(', ')}`,
    numbersRead.length > 0 && `Number: ${numbersRead.join(', ')}${verdict}`,
  ];
  const outline = checks?.foundCorners?.map((corner) => corner.join()).join(' ');
  const pair = photo && [
    `<svg viewBox="0 0 ${photo.width} ${photo.height}" preserveAspectRatio="xMinYMin" role="img" aria-label="The photo">`,
    `<image href="${dataOf(photo.file)}" width="${photo.width}" height="${photo.height}"/>`,
    outline && `<polygon points="${outline}" vector-effect="non-scaling-stroke"/>`,
    '</svg>',
    finished && `<img src="${dataOf(finished)}" alt="The finished picture">`,
  ];
  return [
    `<article><h2>${escaped(known.file)}</h2>`,
    ...lines.map((line) => line && `<p>${escaped(line)}</p>`),
    finished && '<label><input type="checkbox"> Wrong</label>',
    pair && ['<div class="pair">', ...pair, '</div>'].filter(Boolean).join(''),
    '</article>\n',
  ]
    .filter(Boolean)
    .join('');
}

const [photosAt, resultAt, ...others] = process.argv.slice(2);
if (photosAt === undefined || resultAt === undefined || others.length > 0) {
  stop('Call it with two folders: node apps/worker/scripts/rate-photos.ts <photos> <result>');
}
const [folder, result] = (await Promise.all(
  [photosAt, resultAt].map((at) => realFolder(resolve(at))),
)) as [string, string];
const repository = await realpath(new URL('../../..', import.meta.url));
for (const one of [folder, result]) {
  if (`${one}${sep}`.startsWith(`${repository}${sep}`)) {
    stop(
      `Photos and results never go into the repository. Take a folder outside of the repository, and not ${one}`,
    );
  }
}
const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) =>
  stop(`This folder does not open: ${error instanceof Error ? error.message : folder}`),
);
const names = entries
  .filter(
    (entry) => !entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'list.csv',
  )
  .map((entry) => entry.name)
  .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const photos = names.filter((name) => /\.(?:jpe?g|png|webp|hei[cf])$/i.test(name));
if (photos.length === 0) stop(`There is no photo in ${folder}`);
const hasList = entries.some((entry) => entry.name === 'list.csv');
const list = readList(hasList ? await readFile(join(folder, 'list.csv'), 'utf8') : '', photos);
await mkdir(result, { recursive: true });

const say = (line: string) => process.stdout.write(`${line}\n`);
const all: Rated[] = [];
for (const file of photos) {
  const known = list.get(file) ?? { file, grader: null, numbers: [], side: '' };
  const one = await rate(folder, known);
  all.push(one);
  say(`${all.length} of ${photos.length}: ${file}, ${inWords(one)}`);
}
await writeFile(join(result, 'results.csv'), csvOf(all));
await writeFile(join(result, 'sheet.html'), sheetOf(all));

say(`\n${tableOf(all)}\n`);
const broken = all.filter((one) => one.problem !== null).length;
if (broken > 0) say(`Photos that could not be read, with the reason in results.csv: ${broken}`);
const unknown = all.filter((one) => one.numbersRead.length > 0 && one.isRight === null).length;
if (unknown > 0) say(`Numbers that were read, but are not in list.csv to compare: ${unknown}`);
const leftOut = names.filter((name) => !photos.includes(name));
if (leftOut.length > 0) say(`Left out, because they are no photos: ${leftOut.join(', ')}`);
say(`results.csv and sheet.html are in ${result}`);
