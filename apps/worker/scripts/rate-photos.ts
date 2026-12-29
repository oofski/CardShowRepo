/**
 * Tries real photos of slabs in the same way as the worker: which were cut out, which would ask for the corners, and
 * which numbers were read wrong. It needs no server and no key. The photos and the result stay outside of the
 * repository. How to call it and what list.csv is: docs/RUNBOOK.md, "Try real photos of slabs".
 */
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

import {
  checkSide,
  cleanCertNumber,
  DEFAULT_STUDIO_SETTINGS,
  type FoundNumber,
  type Grader,
  GRADERS,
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
  numberIs: 'right' | 'wrong' | 'another number' | null;
  ms: number;
  photo: { file: Buffer; width: number; height: number } | null;
  /** Only with an outline that is sure. */
  finished: Buffer | null;
}

function stop(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const wordsOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Where a folder really is, also behind a link, and also when it is not there yet. */
async function realFolder(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    const isMissing = code === 'ENOENT' || code === 'ENOTDIR'; // the second is a file in the way
    if (!isMissing || dirname(path) === path) throw error;
    return join(await realFolder(dirname(path)), basename(path));
  }
}

const cellsOf = (line: string, separator: string): string[] =>
  Array.from(
    `${separator}${line}`.matchAll(
      new RegExp(`${separator}(?:"((?:[^"]|"")*)"|([^${separator}]*))`, 'g'),
    ),
    ([, quoted, bare = '']) => (quoted?.replaceAll('""', '"') ?? bare).trim(),
  );

/** Computers write one name in several ways: IMG_1.JPG or img_1.jpg, and an accent as one sign or as two. */
const plainName = (name: string) => name.normalize('NFC').toLowerCase();

/** A mistake in the list would count as one of the finder, so nothing begins before the list is right. */
function readList(text: string, photos: readonly string[]): Map<string, Known> {
  const list = new Map<string, Known>();
  const mistakes: string[] = [];
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  // In the countries that write 1,50 Excel puts semicolons between the columns.
  const inFirst = (sign: string) => (lines[0] ?? '').split(sign).length;
  const separator = inFirst(';') > inFirst(',') ? ';' : ',';
  for (const [index, line] of lines.entries()) {
    const cells = cellsOf(line, separator);
    const [name = '', graderText = '', number = '', sideText = ''] = cells;
    const isHeader = index === 0 && name.toLowerCase() === 'file';
    if (isHeader || cells.every((cell) => cell === '')) continue;
    const alike = photos.filter((photo) => plainName(photo) === plainName(name));
    const file = photos.includes(name) ? name : alike[0];
    const grader = readGrader(graderText);
    const numbers = numbersOf(grader, number);
    const side = sideText.toLowerCase();
    if (file === undefined) mistakes.push(`line ${index + 1}: there is no photo "${name}"`);
    else if (file !== name && alike.length > 1) {
      mistakes.push(`line ${index + 1}: "${name}" can be ${alike.join(' or ')}`);
    } else if (list.has(file)) mistakes.push(`line ${index + 1}: "${file}" is there twice`);
    else if (grader === undefined) {
      const all = [...GRADERS, 'raw'].join(', ');
      mistakes.push(`line ${index + 1}: "${graderText}" is not one of ${all}`);
    } else if (number !== '' && numbers.length === 0) {
      const of = grader ?? 'any grader';
      mistakes.push(`line ${index + 1}: "${number}" cannot be a number of ${of}`);
    } else if (!['front', 'back', ''].includes(side)) {
      mistakes.push(`line ${index + 1}: "${sideText}" is not front or back`);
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

/**
 * As the app compares them. What it would not call wrong is not counted as wrong here either: in the whole photo it can
 * be the slab next to it, and on a label more than the number of the slab.
 */
function compare(known: readonly SlabNumber[], read: readonly FoundNumber[]): Rated['numberIs'] {
  if (known.length === 0 || read.length === 0) return null;
  const checks = known.map((one) => checkSide(one, read));
  if (checks.includes('match')) return 'right';
  return checks.every((check) => check === 'differs') ? 'wrong' : 'another number';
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
    return {
      known,
      problem: null,
      checks: pictures.checks,
      doubts: found?.doubts ?? [],
      numbersRead: [...new Set(numbers.map((read) => read.number))],
      numberIs: compare(known.numbers, numbers),
      ms,
      photo: { file: small.file, width: photo.width, height: photo.height },
      finished: pictures.checks?.cornerState === 'found' ? pictures.large : null,
    };
  } catch (error) {
    return {
      known,
      problem: error instanceof BadPhotoError ? error.problem : wordsOf(error),
      checks: null,
      doubts: [],
      numbersRead: [],
      numberIs: null,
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
    const { known, problem, checks, doubts, numbersRead, numberIs, ms } = one;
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
      number_is: numberIs ?? '',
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
      count((one) => one.numberIs === 'right'),
      count((one) => one.numberIs === 'wrong'),
      count((one) => one.numberIs === 'another number'),
      count((one) => one.checks !== null && one.numbersRead.length === 0),
    ];
    return [
      [
        grader ?? 'not said',
        String(own.length),
        count((one) => stateOf(one) === 'found'),
        count((one) => stateOf(one) === 'unsure'),
        count((one) => stateOf(one) === 'not_found'),
        ...(grader === 'raw' ? numbers.map(() => '-') : numbers), // a card without a case has none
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
    'another number',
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
  if (one.numberIs === 'wrong') return 0;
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
  const { known, checks, doubts, numbersRead, numberIs, photo, finished } = one;
  const warnings = checks?.warnings.map((warning) => warning.replaceAll('_', ' ')) ?? [];
  const lines = [
    [known.grader, known.side, inWords(one)].filter(Boolean).join(', '),
    doubts.length > 0 && `Why: ${doubts.join(', ')}`,
    warnings.length > 0 && `Warnings: ${warnings.join(', ')}`,
    numbersRead.length > 0 && `Number: ${[...numbersRead, numberIs].filter(Boolean).join(', ')}`,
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

function cannotWrite(...problems: string[]): never {
  const advice = 'Close the file if it is open in another program, or take another folder.';
  stop([`The result cannot be written. ${advice}`, ...problems].join('\n'));
}

/** One file that cannot be written, such as one that is open in Excel, does not cost the other one. */
async function save(files: Record<string, string | Iterable<string>>, flag: 'a' | 'w') {
  const problems: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    await writeFile(path, content, { flag }).catch((error: unknown) =>
      problems.push(wordsOf(error)),
    );
  }
  if (problems.length > 0) cannotWrite(...problems);
}

const [photosAt, resultAt, ...others] = process.argv.slice(2);
if (photosAt === undefined || resultAt === undefined || others.length > 0) {
  const why = others.length > 0 ? ' A folder with a space in its name needs quotes around it.' : '';
  stop(
    `Call it with two folders: node apps/worker/scripts/rate-photos.ts <photos> <result>.${why}`,
  );
}
const [folder, result] = (await Promise.all(
  // In quotes, which a name with a space needs, the shell does not know ~.
  [photosAt, resultAt].map((at) =>
    realFolder(resolve(at.replace(/^~(?=[/\\]|$)/, () => homedir()))),
  ),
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
  stop(`This folder does not open: ${wordsOf(error)}`),
);
const namesOf = (areFolders: boolean) =>
  entries
    .filter((entry) => entry.isDirectory() === areFolders && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }));
const files = namesOf(false);
const photos = files.filter((name) => /\.(?:jpe?g|png|webp|hei[cf])$/i.test(name));
const listName = files.find((name) => name.toLowerCase() === 'list.csv');
const leftOut = files.filter((name) => !photos.includes(name) && name !== listName);
const folders = namesOf(true);
const notLookedInto = folders.length > 0 && `Not looked into these folders: ${folders.join(', ')}`;
if (photos.length === 0) {
  stop([`There is no photo in ${folder}`, notLookedInto].filter(Boolean).join('\n'));
}
const almost = leftOut.find((name) => /^list\b/i.test(name));
if (listName === undefined && almost !== undefined) {
  stop(`The list has to be called list.csv, and this one is "${almost}". Please save it as that.`);
}
const list = readList(listName ? await readFile(join(folder, listName), 'utf8') : '', photos);
// Before minutes of work: can it be written? Until the end this changes nothing in a result that is there already.
const [table, sheet] = [join(result, 'results.csv'), join(result, 'sheet.html')];
await mkdir(result, { recursive: true }).catch((error: unknown) => cannotWrite(wordsOf(error)));
await save({ [table]: '', [sheet]: '' }, 'a');

const say = (line: string) => process.stdout.write(`${line}\n`);
if (listName === undefined) {
  say('There is no list.csv in this folder, so no number can be compared.');
}
const all: Rated[] = [];
for (const file of photos) {
  const known = list.get(file) ?? { file, grader: null, numbers: [], side: '' };
  const one = await rate(folder, known);
  all.push(one);
  say(`${all.length} of ${photos.length}: ${file}, ${inWords(one)}`);
}

say(`\n${tableOf(all)}\n`);
const broken = all.filter((one) => one.problem !== null).length;
if (broken > 0) say(`Photos that could not be read, with the reason in results.csv: ${broken}`);
const unknown = all.filter((one) => one.numbersRead.length > 0 && one.numberIs === null).length;
if (unknown > 0) {
  const why = listName === undefined ? 'there is no list.csv' : 'they are not in list.csv';
  say(`Numbers that were read, but not compared, because ${why}: ${unknown}`);
}
if (leftOut.length > 0) say(`Left out, because they are no photos: ${leftOut.join(', ')}`);
if (notLookedInto) say(notLookedInto);
await save({ [table]: csvOf(all), [sheet]: sheetOf(all) }, 'w');
say(`results.csv and sheet.html are in ${result}`);
