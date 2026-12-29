import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';

import { code, photograph, psaLabel, rawCard, slab, toJpeg } from './slab/draw.ts';

// The script as a person runs it, on slabs that are drawn.

const root = fileURLToPath(new URL('../../..', import.meta.url));
const script = join(root, 'apps/worker/scripts/rate-photos.ts');

function run(...folders: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...folders], {
    encoding: 'utf8',
    env: { HOME: tmpdir() }, // it needs no setting and no key
  });
  return { status, stdout, stderr };
}

/** Goes away after the test. */
async function newFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'rate photos-')); // also with a space
  onTestFinished(() => rm(folder, { recursive: true }));
  return folder;
}

const good = async () =>
  toJpeg(await photograph([...slab(345, 330, psaLabel('84512277'))], { grain: 5 }));

describe('a folder of photos', () => {
  let folder = '';
  let done: ReturnType<typeof run>;
  let sheet = '';
  let results: Record<string, Record<string, string>> = {};

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'rate-photos-'));
    const photos = join(folder, 'photos');
    await mkdir(join(photos, 'PSA'), { recursive: true });
    const file = await good();
    const files: Record<string, Buffer | string> = {
      'good.jpg': file,
      'other.jpg': file,
      'two, "stacked".jpg': await toJpeg(
        await photograph([...slab(385, 365), ...slab(345, 330, psaLabel('84512277'))]),
      ),
      // It lies behind another slab, and only the code of that one can be read.
      'behind.jpg': await toJpeg(
        await photograph([...slab(385, 365), ...slab(345, 330, psaLabel('77776666'))]),
      ),
      'longer.jpg': await toJpeg(
        await photograph(
          slab(345, 330, code({ type: 'code128', text: '4012345001105', x: 40, y: 20, module: 4 })),
        ),
      ),
      'table.jpg': await toJpeg(await photograph([])),
      'broken.jpg': '<img src=x>',
      'card.jpg': await toJpeg(await photograph(rawCard(300, 370))),
      'nobody <b>said.jpg': file,
      '.DS_Store': 'of a Mac',
      'notes.txt': 'no photo',
      // As Excel saves it: with a mark in front, and with quotes where they are needed.
      'list.csv': [
        '\ufefffile,grader,number,side',
        'good.jpg,PSA,84512277,front',
        'other.jpg,psa,11112222,back',
        '"two, ""stacked"".jpg",PSA,,',
        'behind.jpg,PSA,84512277,front',
        'longer.jpg,CGC,4012345001,front',
        'table.jpg,CGC',
        'broken.jpg,PSA,,',
        'card.jpg,raw,,front',
        '',
      ].join('\r\n'),
    };
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(photos, name), content);
    }
    done = run(photos, join(folder, 'new', 'result'));
    if (done.status !== 0) return; // each test then says what is missing
    sheet = await readFile(join(folder, 'new/result/sheet.html'), 'utf8');
    const text = await readFile(join(folder, 'new/result/results.csv'), 'utf8');
    const [head = [], ...rows] = text
      .trim()
      .split('\r\n')
      .map((line) =>
        Array.from(line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g), ([, quoted, bare]) =>
          (quoted ?? bare ?? '').replaceAll('""', '"'),
        ),
      );
    results = Object.fromEntries(
      rows.map((row) => [
        row[0] ?? '',
        Object.fromEntries(head.map((name, at) => [name, row[at] ?? ''])),
      ]),
    );
  });
  afterAll(() => rm(folder, { recursive: true }));

  it('goes through to the end and leaves two files', async () => {
    expect(done).toMatchObject({ status: 0, stderr: '' });
    expect(await readdir(join(folder, 'new/result'))).toEqual(['results.csv', 'sheet.html']);
    expect(done.stdout).toContain('notes.txt');
    expect(done.stdout).not.toContain('.DS_Store');
    expect(done.stdout).toContain('Not looked into these folders: PSA\n');
  });

  it('counts a good slab as sure, with the right number', () => {
    expect(results['good.jpg']).toMatchObject({
      grader: 'PSA',
      side: 'front',
      state: 'found',
      doubts: '',
      number_read: '84512277',
      number_is: 'right',
      problem: '',
    });
    const { width, blur, warnings, label_glare, card_glare, ms } = results['good.jpg'] ?? {};
    expect(Math.abs(Number(width) - 810)).toBeLessThan(5);
    expect(Number(blur)).toBeGreaterThan(0);
    expect(warnings).toContain('too_small');
    expect(Number(label_glare)).toBeLessThan(1);
    expect(card_glare).toBe('0');
    expect(Number(ms)).toBeGreaterThan(0);
  });

  it('counts another number than the one in the list as wrong', () => {
    expect(results['other.jpg']).toMatchObject({
      grader: 'PSA',
      side: 'back',
      state: 'found',
      number_read: '84512277',
      number_is: 'wrong',
    });
  });

  it('keeps apart the number of something else, which the app would not call wrong either', () => {
    expect(results['behind.jpg']).toMatchObject({
      state: 'unsure',
      number_read: '77776666',
      number_is: 'another number',
    });
    // Only of PSA do we know that a barcode holds the number and nothing else.
    expect(results['longer.jpg']).toMatchObject({
      state: 'found',
      number_read: '4012345001105',
      number_is: 'another number',
    });
    expect(sheet).toContain('<p>Number: 77776666, another number</p>');
  });

  it('says why it asks for the corners, and when there is no outline', () => {
    const stack = results['two, "stacked".jpg'];
    expect(stack).toMatchObject({ grader: 'PSA', state: 'unsure', width: '' });
    expect(stack?.['doubts']).not.toBe('');
    expect(results['table.jpg']).toMatchObject({
      grader: 'CGC',
      state: 'not_found',
      doubts: '',
      number_read: '',
      number_is: '',
    });
  });

  it('gives a line to a broken file, and goes on', () => {
    expect(results['broken.jpg']).toMatchObject({ state: '', problem: 'unsupported_type' });
    expect(Object.keys(results)).toHaveLength(9);
  });

  it('tries a card without a case, and a photo that nobody has listed as a slab', () => {
    expect(results['card.jpg']).toMatchObject({ grader: 'raw', state: 'found', number_is: '' });
    expect(results['nobody <b>said.jpg']).toMatchObject({
      grader: '',
      state: 'found',
      number_read: '84512277',
      number_is: '', // nobody can say
    });
  });

  it('shows a table with a line for each grader', () => {
    const lines = done.stdout.split('\n').map((line) => line.trim().split(/ {2,}/));
    const table = lines.slice(lines.findIndex(([first]) => first === 'grader'));
    expect(table.slice(0, 5)).toEqual([
      [
        'grader',
        'photos',
        'sure',
        'asked for the corners',
        'not found',
        'number right',
        'number wrong',
        'another number',
        'no number read',
      ],
      ['PSA', '5', '2', '2', '0', expect.any(String), '1', '1', expect.any(String)],
      ['CGC', '2', '1', '0', '1', '0', '0', '1', '1'],
      ['raw', '1', '1', '0', '0', '-', '-', '-', '-'],
      ['not said', '1', '1', '0', '0', '0', '0', '0', '0'],
    ]);
  });

  it('shows the photos with their outline, the wrong and doubtful ones first', () => {
    const names = Array.from(sheet.matchAll(/<h2>(.*?)<\/h2>/g), ([, name]) => name);
    expect(names).toEqual([
      'other.jpg',
      'behind.jpg',
      'two, &quot;stacked&quot;.jpg',
      'table.jpg',
      'broken.jpg',
      'card.jpg',
      'good.jpg',
      'longer.jpg',
      'nobody &lt;b&gt;said.jpg',
    ]);
    expect(sheet.match(/<polygon/g)).toHaveLength(7); // not on the empty table, and not on the broken one
    // Five pairs of a sure outline and its finished picture. A person looks at them.
    expect(sheet.match(/<input type="checkbox"/g)).toHaveLength(5);
  });

  it('loads nothing from the internet', () => {
    expect(sheet).toContain(`content="default-src 'none';`);
    const loaded = Array.from(sheet.matchAll(/(?:src|href)="([^"]{0,12})/g), ([, from]) => from);
    expect(loaded.length).toBeGreaterThan(8);
    expect(new Set(loaded)).toEqual(new Set(['data:image/w']));
    expect(sheet).not.toMatch(/https?:/);
  });
});

describe('a list as people write it', () => {
  it('has semicolons, other capitals, and names as another computer writes them', async () => {
    const folder = await newFolder();
    await writeFile(join(folder, 'Acun\u0303a.JPG'), await good());
    const list = ['File;Grader;Number;Side', 'acu\u00f1a.jpg;psa;84512277;Front'];
    await writeFile(join(folder, 'List.csv'), list.join('\r\n'));
    // In quotes the shell leaves the ~ as it is.
    const { status, stdout, stderr } = run(folder.replace(tmpdir(), '~'), join(folder, 'result'));
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    expect(stdout).not.toContain('list.csv');
    const text = await readFile(join(folder, 'result/results.csv'), 'utf8');
    expect(text).toMatch(/\r\nAcun\u0303a\.JPG,PSA,front,found,.*,84512277,right,/);
  });

  it('is missing: it says so first, and goes on', async () => {
    const folder = await newFolder();
    await writeFile(join(folder, '1.jpg'), '');
    const { status, stdout } = run(folder, join(folder, 'result'));
    expect(status).toBe(0);
    expect(stdout).toMatch(/^There is no list\.csv in this folder.*\n1 of 1: 1\.jpg/);
  });

  it('has a slightly other name: it says which', async () => {
    const folder = await newFolder();
    await writeFile(join(folder, '1.jpg'), '');
    await writeFile(join(folder, 'list.csv.txt'), '1.jpg,PSA');
    const { status, stdout, stderr } = run(folder, join(folder, 'result'));
    expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
    expect(stderr).toContain('"list.csv.txt"');
  });
});

describe('a result that cannot be written', () => {
  it('stops before the first photo, with a sentence', async () => {
    const folder = await newFolder();
    await writeFile(join(folder, '1.jpg'), '');
    await mkdir(join(folder, 'taken/results.csv'), { recursive: true });
    for (const result of ['1.jpg', '1.jpg/result', 'taken']) {
      const { status, stdout, stderr } = run(folder, join(folder, result));
      expect({ status, stdout }).toEqual({ status: 1, stdout: '' });
      expect(stderr).toMatch(/^The result cannot be written/);
      expect(stderr).not.toContain('    at ');
    }
  });

  // This place opens like a file, and is always full. A Mac has none.
  it.skipIf(!existsSync('/dev/full'))('still shows the table, and keeps the sheet', async () => {
    const folder = await newFolder();
    await writeFile(join(folder, '1.jpg'), '');
    await mkdir(join(folder, 'result'));
    await symlink('/dev/full', join(folder, 'result/results.csv'));
    const { status, stdout, stderr } = run(folder, join(folder, 'result'));
    expect(status).toBe(1);
    expect(stdout).toContain('asked for the corners');
    expect(stderr).toMatch(/^The result cannot be written/);
    expect(await readFile(join(folder, 'result/sheet.html'), 'utf8')).toContain('1.jpg');
  });
});

describe('before it begins', () => {
  it('refuses a folder inside of the repository', async () => {
    const outside = await newFolder();
    const link = join(outside, 'link');
    await symlink(join(root, 'docs'), link);
    const inside = join(root, 'apps/worker/rated/photos');
    for (const [photos, result] of [
      [outside, inside],
      [outside, root],
      [outside, join(link, 'result')],
      [join(root, 'docs'), outside],
      [link, outside],
    ] as const) {
      expect(run(photos, result)).toEqual({
        status: 1,
        stdout: '',
        stderr: expect.stringContaining('outside of the repository') as string,
      });
    }
    expect(existsSync(join(root, 'apps/worker/rated'))).toBe(false);
    expect(existsSync(join(root, 'docs/result'))).toBe(false);
  });

  it('says how to call it, and when there is no photo', async () => {
    const folder = await newFolder();
    await mkdir(join(folder, 'CGC'));
    const missing = join(folder, 'none');
    for (const [folders, words] of [
      [[folder], 'Call it with two folders'],
      [[...folder.split(' '), folder], 'with a space in its name needs quotes'],
      [[missing, folder], 'does not open'],
      [[folder, missing], 'There is no photo'],
      [[folder, missing], 'Not looked into these folders: CGC'],
    ] as const) {
      const { status, stderr } = run(...folders);
      expect(status).toBe(1);
      expect(stderr).toContain(words);
    }
    expect(existsSync(missing)).toBe(false);
  });

  it('names the lines of list.csv that need a correction', async () => {
    const folder = await newFolder();
    const lines = [
      'file,grader,number,side',
      '1.jpg,PSB',
      '2.jpg,PSA,8.45E+07', // what Excel makes of a number in a narrow column
      '3.jpg,raw,84512277',
      '4.jpg,PSA,,top',
      '5.jpg,PSA,84512277,front',
      '5.jpg,PSA,84512277,back',
      'gone.jpg,PSA',
      ',,,',
      '6.jpg,,84512277',
    ];
    await writeFile(join(folder, 'list.csv'), lines.join('\n'));
    for (const number of [1, 2, 3, 4, 5, 6]) await writeFile(join(folder, `${number}.jpg`), '');
    const { status, stderr } = run(folder, join(folder, 'result'));
    expect(status).toBe(1);
    const named = Array.from(stderr.matchAll(/line (\d)/g), ([, line]) => Number(line));
    expect(named).toEqual([2, 3, 4, 5, 7, 8]);
    expect(existsSync(join(folder, 'result'))).toBe(false);
  });
});
