import { businessConfig } from '@app/config';
import { cards, users } from '@app/db';
import { addSampleData } from '@app/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { isReservedName, lineSchema, newHandleSchema, newNameSchema } from '../src/fields.ts';
import { startTestApi, type TestApi } from './test-api.ts';
import { codeOf, errorOf, times } from './test-deals.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 20 });
});
afterAll(() => api.close());

const { minimumAge } = businessConfig;
let count = 0;
const signUp = (values: { handle?: string; displayName?: string }) =>
  api.call(api.auth.addUser(), 'POST', '/v1/me', {
    handle: `person_${(count += 1)}`,
    displayName: 'Pat Lee',
    confirmedAge: minimumAge,
    ...values,
  });
const RESERVED = [
  'admin',
  'administrator',
  'moderator',
  'official',
  'staff',
  'support',
  'helpdesk',
  'verified',
  'stripe',
  'paypal',
];

describe('a display name', () => {
  const rename = async (displayName: string) => {
    const person = await api.addPerson();
    const response = await api.call(person, 'PATCH', '/v1/me', { displayName });
    const [row] = await api.db.select().from(users).where(eq(users.id, person.id));
    return { response, saved: row?.displayName };
  };

  it.each([
    ...RESERVED.map((word) => word.toUpperCase()),
    ...RESERVED.map((word) => `The ${word}24`),
    'Card Show Support',
    'Official Rookies',
    'Help Desk',
    'help-desk',
    'Card_Support',
    'Súpport',
    'Ｓｕｐｐｏｒｔ',
    '𝐒𝐮𝐩𝐩𝐨𝐫𝐭',
    'Support™',
    'Sup\u00adport',
    '李admin',
    'Paul ✅ Verified',
    'Paul ✅',
    'Paul ☑\ufe0f',
    'Paul ✔',
    'Раul', // the first two letters are Cyrillic
    'Suppοrt', // a Greek o
    'Р𝐚𝐮𝐥', // a Cyrillic letter before bold ones
  ])('cannot look like us or like a check of ours: %s', async (name) => {
    const { response, saved } = await rename(name);
    expect(codeOf(response)).toBe('400 invalid_request');
    expect(errorOf(response).details).toEqual([{ path: '/displayName', issue: 'reserved_name' }]);
    expect(response.body).not.toContain(name);
    expect(saved).toBe('Test Person');
    expect(codeOf(await signUp({ displayName: name }))).toBe('400 invalid_request');
  });

  it.each(['\u3164', '\u200b\u200d', '\u2800', '\u00ad', '...', '🃏', '\u0301'])(
    'needs a letter or a number that people see: %j',
    async (name) => {
      const { response, saved } = await rename(name);
      expect(codeOf(response)).toBe('400 invalid_request');
      expect(saved).toBe('Test Person');
    },
  );

  it.each([
    'José Ramírez',
    'Zoë',
    "O'Brien & Sons",
    'D’Angelo',
    'J',
    '7',
    'Nguyễn Văn Ánh',
    'Łukasz Żółć',
    '李雷',
    '김민준',
    '김민준'.normalize('NFD'),
    'さくら カード',
    'محمد علي',
    'דוד כהן',
    'Иван Петров',
    'Γιώργος',
    'प्रिया',
    'Supporters Club',
    'Staffordshire Cards',
    'Stripes and Solids',
    'Badminton Cards',
    'Unofficial Cards',
    'Moderna Cards',
    'Card 🃏 King',
    'Joe ❤',
    'Cards @ Table #12 (Dallas)',
    'Магазин №1', // one sign, and no Latin letters
    'Αθλητικές Κάρτες™',
  ])('can be that of a person or a shop: %s', async (name) => {
    const { response, saved } = await rename(name);
    expect([codeOf(response), saved]).toEqual(['200', name]);
    expect(codeOf(await signUp({ displayName: name }))).toBe('201');
  });

  it('loses what nobody sees', async () => {
    expect((await rename('\u200bPa\u00adul \u200b')).saved).toBe('Paul');
    expect((await rename('علی\u200cرضا')).saved).toBe('علیرضا');
    // What does not count is not there: 50 letters are 50 letters.
    expect((await rename(`${'x'.repeat(50)}\u200b`)).saved).toBe('x'.repeat(50));
  });

  it('that is there already keeps nobody from anything else', async () => {
    const person = await api.addPerson({}, { displayName: 'Card Show Support ✅' });
    person.email = 'changed@example.com';
    const me = await api.call(person, 'GET', '/v1/me');
    expect(me.json()).toMatchObject({ email: person.email, displayName: 'Card Show Support ✅' });
    expect(codeOf(await api.call(person, 'POST', '/v1/seller'))).toBe('201');
    const added = await api.call(person, 'POST', '/v1/items', { cardId: await api.addCard() });
    expect(codeOf(added)).toBe('201');
    expect(codeOf(await api.call(person, 'PATCH', '/v1/me', { displayName: 'Card Show' }))).toBe(
      '200',
    );
  });
});

describe('a new handle', () => {
  it.each([
    'help_desk',
    ...RESERVED.flatMap((word) => [word, `${word}1`, `${word}_`, `my_${word}`, `x_${word}_y`]),
  ])('cannot look like us: %s', async (handle) => {
    const response = await signUp({ handle });
    expect(codeOf(response)).toBe('400 invalid_request');
    expect(errorOf(response).details).toEqual([{ path: '/handle', issue: 'reserved_name' }]);
  });

  it('names every field that is refused', async () => {
    const response = await signUp({ handle: 'the_admin', displayName: 'Support' });
    expect(errorOf(response).details).toEqual([
      { path: '/handle', issue: 'reserved_name' },
      { path: '/displayName', issue: 'reserved_name' },
    ]);
  });

  it.each(['___', 'a_b', '_7_'])('needs two letters or digits in a row: %s', async (handle) => {
    expect(codeOf(await signUp({ handle }))).toBe('400 invalid_request');
  });

  it.each(['supporters', 'staffordshire', 'badminton', 'stripes_up', 'help_me', 'null', 'x_99'])(
    'can be %s',
    async (handle) => {
      expect(codeOf(await signUp({ handle }))).toBe('201');
    },
  );

  it.each([
    ['dallas_cards', 'da11as_cards'],
    ['dallas_kings', 'dallaskings'],
    ['corner_shop', 'comer_shop'],
    ['wood_and_wax', 'vvood_and_wax'],
    ['oslo_cards', '0sl0_cards'],
    ['mike_i', 'mike_1'],
  ])('goes to one of two people who ask for %s and %s at the same moment', async (one, two) => {
    const answers = await times(10, (index) => signUp({ handle: index % 2 === 0 ? one : two }));
    const codes = answers.map(codeOf).toSorted();
    expect(codes).toEqual(['201', ...Array.from({ length: 9 }, () => '409 handle_taken')]);
  });
});

it('refuses no name and no handle of the made-up data', async () => {
  const size = { sellers: 300, cards: 10, boxes: 1, listings: 10, privateItems: 1 };
  await addSampleData(api.database.owner, { ...size, shows: 1, boothsPerShow: 1 });
  const people = await api.db.select().from(users);
  expect(people.length).toBeGreaterThan(300);
  const refused = people.filter(
    ({ handle, displayName }) =>
      handle.startsWith('sample_') &&
      (isReservedName(handle) ||
        isReservedName(displayName) ||
        !newHandleSchema.safeParse(handle).success ||
        newNameSchema.safeParse(displayName).data !== displayName),
  );
  expect(refused).toEqual([]);
});

describe('one line of text', () => {
  it('loses what nobody sees, and something has to be left', () => {
    const line = lineSchema(5);
    expect(line.parse(' \u00ada\u200bb\ufeff ')).toBe('ab');
    expect(line.parse('a\u2064\u2064\u2064\u2064\u2064')).toBe('a');
    for (const text of ['\u00ad', ' \u200b ', '\u2800', '\u3164', 'a\u202eb', 'a\nb', 'abcdef']) {
      expect(line.safeParse(text).success).toBe(false);
    }
  });

  it('is the same card in a list with soft hyphens', async () => {
    const owner = await api.addPerson();
    await api.addSeller(owner);
    const list = (player: string, set: string) =>
      `Sport,Brand,Year,Set,Card #,Player\nBaseball,Topps,2024,${set},7,${player}`;
    for (const csv of [
      list('Shohei Ohtani', 'Heritage'),
      list('Sho\u00adhei Ohtani', 'Heri\u00adtage'),
    ]) {
      const imported = await api.call(owner, 'POST', '/v1/items/import', csv);
      expect(imported.json()).toMatchObject({ imported: 1 });
    }
    const saved = await api.db.select().from(cards).where(eq(cards.setName, 'Heritage'));
    expect(saved.map(({ player }) => player)).toEqual(['Shohei Ohtani']);
  });
});
