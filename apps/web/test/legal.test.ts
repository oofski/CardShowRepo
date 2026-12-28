import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';

import { announced, inForce, legalDay, termsToAgree } from '../src/legal.ts';
import { legalText, readLegal } from '../src/server/legal.ts';

/** Two clauses and about 5,000 characters, with everything that a page can show. */
const BODY = [
  '## 1. Who we are',
  'We run this site. Write to help@example.com or see https://example.com/about.',
  '### 1.1 Words',
  '**You** means whoever uses it.\nA line of its own.',
  '- One point\n- Another one',
  ...Array.from(
    { length: 40 },
    (_, n) => `(${n}) You pay the seller at the table, and we take no fee.`,
  ),
  '## 2. The rest',
  'A price of $5 is < $6, 100% of it, and "drafts" of a bank are fine; so is 1 * 2.\nNobody pays by check, draft or cash.',
  'x'.repeat(2_500),
].join('\n\n');
const text = (body = BODY, first = 'Reviewed by a lawyer: 2027-02-20') => `${first}\n\n${body}\n`;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'legal-'));
});
afterEach(() => rmSync(folder, { recursive: true }));

function put(files: Record<string, string>, place = folder): void {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(place, name)), { recursive: true });
    writeFileSync(join(place, name), content);
  }
}
const problemsWith = (files: Record<string, string>) => {
  put(files);
  const read = readLegal(folder);
  return 'problems' in read ? read.problems : [];
};

describe('the texts of a lawyer', () => {
  it('are none at first', () => {
    const none = { terms: [], privacy: [] };
    expect(readLegal(join(folder, 'missing'))).toEqual(none);
    put({ 'README.md': 'How to put a text here' });
    expect(readLegal(folder)).toEqual(none);
  });

  it('are known by their days, the oldest first', () => {
    expect(BODY.length).toBeGreaterThan(5_000);
    put({
      'terms/2027-06-01.md': text(),
      'terms/2027-03-01.md': text(),
      'privacy/2027-02-20.md': text(), // the day of the review itself
      'README.md': '',
    });
    expect(readLegal(folder)).toEqual({
      terms: ['2027-03-01', '2027-06-01'],
      privacy: ['2027-02-20'],
    });
  });

  it('may come from Windows, and with a space that nobody sees', () => {
    const typed = `\uFEFF${text().replaceAll('\n', ' \r\n')}`;
    expect(problemsWith({ 'terms/2027-03-01.md': typed })).toEqual([]);
  });

  it.each([
    'terms/2027-02-30.md',
    'terms/2027-3-1.md',
    'terms/2027-03-01.txt',
    'terms/2027-03-01-draft.md',
    'terms/first.md',
    'privacy/README.md',
    'privacy/.2027-03-01.md.swp',
  ])('are refused with a name that is no real day: %s', (name) => {
    expect(problemsWith({ [name]: text() })).toEqual([
      `legal/${name}: the name has to be the day from which the text holds, such as 2027-03-01.md`,
    ]);
  });

  it.each(['term/2027-03-01.md', 'Terms/2027-03-01.md', '2027-03-01.md', 'terms.md'])(
    'are not overlooked in a wrong place: %s',
    (name) => {
      expect(problemsWith({ [name]: text() })).toEqual([
        `legal/${name.split('/')[0]}: only README.md and the folders terms and privacy belong here`,
      ]);
    },
  );

  it.each([
    ['', 'the first line has to be'],
    ['Reviewed by a lawyer', 'the first line has to be'],
    ['Reviewed by a lawyer: soon', 'the first line has to be'],
    ['Reviewed by a lawyer: 2027-02-31', 'the first line has to be'],
    ['Reviewed by a lawyer: 2027-02-20 (in part)', 'the first line has to be'],
    ['Not reviewed by a lawyer: 2027-02-20', 'the first line has to be'],
    ['Reviewed by a lawyer: 2027-03-02', 'the lawyer has seen it only after the day'],
  ])('are refused when they begin with %j', (first, problem) => {
    expect(problemsWith({ 'terms/2027-03-01.md': text(BODY, first) })).toEqual([
      expect.stringContaining(`legal/terms/2027-03-01.md: ${problem}`),
    ]);
  });

  it.each([
    ['fewer than 1,000 characters', `## 1. Short\n\n${'x'.repeat(980)}`],
    ['no heading', BODY.replaceAll(/^#+ /gm, '')],
    ['no heading', `${'x'.repeat(1_000)}\n\n### Only a small one`],
    ...[
      'DRAFT',
      'Draft. Not in force.',
      'draft of March 3',
      '**Draft**',
      '## Terms (Draft 2)',
      'A second DRAFT',
      '(draft)',
    ].map((line) => ['“Draft”', `${line}\n\n${BODY}`] as const),
    ...['TODO: refunds', 'Todo: ask her', 'A price (todo)'].map(
      (line) => ['“TODO”', `${BODY}\n\n${line}`] as const,
    ),
    ...['The fee is TBD.', 'The fee is tbd.'].map(
      (line) => ['“TBD”', `${BODY}\n\n${line}`] as const,
    ),
    ['“lorem ipsum”', `${BODY}\n\nLorem ipsum dolor`],
    ['a blank', `${BODY}\n\nBetween us and ____ in Texas`],
    ['“{”', `${BODY}\n\nWrite to {{ email }}.`],
    ['“{”', `${BODY}\n\nWrite to {email}.`],
    ['square brackets', `${BODY}\n\nWe are [NAME OF THE COMPANY].`],
    ['square brackets', `${BODY}\n\nSee [our site](https://example.com).`],
    ['square brackets', `${BODY}\n\n![](https://example.com/seal.png)`],
    ['a tag', `${BODY}\n\n<p>One</p>`],
    ['a tag', `${BODY}\n\nOne<br/>two`],
    ['a tag', `${BODY}\n\n<!-- ask her again -->`],
    ['a heading that is not ## or ###', `# Terms\n\n${BODY}`],
    ['a heading that is not ## or ###', `${BODY}\n\n#### 1.1.1 Small`],
    ['a heading that is not ## or ###', `${BODY}\n\n##Two`],
    ['a table', `${BODY}\n\n| Fee | 4% |`],
    ['a letter that nobody can read', `${BODY}\n\nIt\uFFFDs ours`],
  ])('are refused with %s', (what, body) => {
    const problems = problemsWith({ 'privacy/2027-03-01.md': text(body) });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^legal\/privacy\/2027-03-01\.md: /);
    expect(problems[0]).toContain(what);
  });

  it('are refused with all that is wrong at once, and nothing of what they say', () => {
    const problems = problemsWith({
      'terms/2027-03-01.md': 'Secret words\n\n[Hunter] TODO',
      'privacy/soon.md': 'Secret words',
    });
    expect(problems).toHaveLength(6);
    expect(problems.join()).not.toMatch(/Secret|Hunter/);
  });
});

it('gives the text of a version in the list, without the line for us', () => {
  vi.spyOn(process, 'cwd').mockReturnValue(folder); // the folder of the app, where the server runs
  put(
    { 'terms/2027-03-01.md': text(), 'secret.md': 'x', 'terms/later.md': 'x' },
    join(folder, 'legal'),
  );
  expect(legalText('terms', '2027-03-01')).toBe(BODY);
  for (const version of ['2027-03-02', 'later', '', '../secret', '..', '2027-03-01.md']) {
    expect(legalText('terms', version)).toBeUndefined();
  }
  expect(legalText('privacy', '2027-03-01')).toBeUndefined();
  vi.restoreAllMocks();
});

describe('the version that holds', () => {
  const versions = ['2027-03-01', '2027-06-01', '2027-09-01'];
  const at = (time: string) => Date.parse(time);

  test.each([
    ['2027-03-01T11:59:59Z', undefined, '2027-03-01'],
    ['2027-03-01T12:00:00Z', '2027-03-01', '2027-06-01'],
    ['2027-06-01T12:00:00Z', '2027-06-01', '2027-09-01'],
    ['2028-01-01T00:00:00Z', '2027-09-01', undefined],
  ])('at %s is %s, and %s is announced', (time, present, next) => {
    expect(inForce(versions, at(time))).toBe(present);
    expect(announced(versions, at(time))).toBe(next);
    expect([inForce([], at(time)), announced([], at(time))]).toEqual([undefined, undefined]);
  });

  it('is written as a day that is the same everywhere', () => {
    expect(versions.map(legalDay)).toEqual(['March 1, 2027', 'June 1, 2027', 'September 1, 2027']);
  });

  test.each([
    ['nobody before there are any', null, '2027-01-01T00:00:00Z', undefined],
    ['whoever has never agreed', null, '2027-03-02T00:00:00Z', '2027-03-01'],
    ['whoever has agreed to those before', '2027-03-01', '2027-06-02T00:00:00Z', '2027-06-01'],
    ['nobody who has agreed to them', '2027-06-01', '2027-06-02T00:00:00Z', undefined],
    ['nobody who has agreed to newer ones', '2027-09-01', '2027-06-02T00:00:00Z', undefined],
    ['nobody with an API of before', undefined, '2027-06-02T00:00:00Z', undefined],
  ])('is asked of %s', (_, agreed, time, version) => {
    expect(termsToAgree(agreed, versions, at(time))).toBe(version);
  });
});

/** The script in a small repository of its own. */
describe('npm run legal:check', () => {
  const ours = new URL('../', import.meta.url).pathname;
  const git = (...command: string[]) => execFileSync('git', command, { cwd: folder });
  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=x', '-c', 'user.email=x', 'commit', '--quiet', '--message=x');
  };
  const check = (...options: string[]) => {
    const script = join(folder, 'apps/web/scripts/legal.ts');
    const { status, stderr } = spawnSync(process.execPath, [script, ...options], {
      encoding: 'utf8',
    });
    return { status, stderr };
  };
  const [PAST, TO_COME] = [
    'apps/web/legal/terms/2026-01-01.md',
    'apps/web/legal/terms/2999-01-01.md',
  ];
  const reviewed = text(BODY, 'Reviewed by a lawyer: 2025-12-01');

  beforeEach(() => {
    for (const part of ['scripts/legal.ts', 'src/server/legal.ts', 'src/legal.ts']) {
      cpSync(join(ours, part), join(folder, 'apps/web', part));
    }
    cpSync(join(ours, 'package.json'), join(folder, 'apps/web/package.json')); // "type": "module"
    symlinkSync(join(ours, '../../node_modules'), join(folder, 'node_modules'));
    put({ [PAST]: reviewed, [TO_COME]: reviewed, '.gitignore': 'node_modules' });
    git('init', '--quiet');
    commit();
  });

  it('passes when nothing has changed, and when there is a new text', () => {
    expect(check()).toEqual({ status: 0, stderr: '' });
    put({ 'apps/web/legal/terms/2026-02-01.md': reviewed });
    commit();
    expect(check('--since', 'HEAD^')).toEqual({ status: 0, stderr: '' });
  });

  it('names a text that is half finished', () => {
    put({ [TO_COME]: 'soon' });
    const { status, stderr } = check();
    expect(status).toBe(1);
    expect(stderr).toContain('legal/terms/2999-01-01.md: ');
  });

  it('lets a text change until its day has come', () => {
    put({ [TO_COME]: `${reviewed}\nOne more line.` });
    commit();
    expect(check('--since', 'HEAD^').status).toBe(0);
    rmSync(join(folder, TO_COME));
    commit();
    expect(check('--since', 'HEAD^').status).toBe(0);
  });

  it.each(['changed', 'deleted', 'renamed'] as const)(
    'refuses one that was %s afterwards',
    (how) => {
      if (how === 'changed') put({ [PAST]: `${reviewed}\nOne more line.` });
      if (how === 'deleted') rmSync(join(folder, PAST));
      if (how === 'renamed') {
        renameSync(join(folder, PAST), join(folder, 'apps/web/legal/terms/2026-01-02.md'));
      }
      commit();
      expect(check().status).toBe(0);
      const { status, stderr } = check('--since', 'HEAD^');
      expect(status).toBe(1);
      expect(stderr).toContain('legal/terms/2026-01-01.md: its day has come');
    },
  );

  it('fails for a commit that is not there', () => {
    expect(check('--since', 'nowhere').status).not.toBe(0);
  });
});
