import { readFileSync } from 'node:fs';

import { cleanTableNumber } from '@app/domain';
import { expect, test } from 'vitest';

import { cardLine, cardName } from '../src/text/card-name.ts';
import { money, moneyProblem, plainMoney, priceText, readMoney } from '../src/text/money.ts';
import { placeText, tableText } from '../src/text/place.ts';
import {
  dateIn,
  dayText,
  leftText,
  monthText,
  openText,
  showDay,
  showDays,
  showHour,
  timeText,
} from '../src/text/times.ts';

test('money is whole cents, and shows them only when there are any', () => {
  expect([42_000, 28_950, 115_000, 0, 5, 128_999_950, -1_250].map(money)).toEqual([
    '$420',
    '$289.50',
    '$1,150',
    '$0',
    '$0.05',
    '$1,289,999.50',
    '-$12.50',
  ]);
});

test.each([
  ['420', 42_000],
  ['$40', 4_000],
  ['$ 40', 4_000],
  [' 40 ', 4_000],
  ['40.5', 4_050],
  ['40.50', 4_050],
  ['40.', 4_000],
  ['.5', 50],
  ['0', 0],
  ['1,250', 125_000],
  ['1,250.75', 125_075],
  ['1,250,000', 125_000_000],
  ['007', 700],
  ['0.29', 29],
  ['1.15', 115],
  ['4.35', 435],
  ['10,000,000', 1_000_000_000],
  ['', null],
  ['  ', null],
])('reads %j as %j cents', (text, cents) => {
  expect(readMoney(text)).toBe(cents);
});

test.each([
  '1,25',
  '1,2500',
  '12,50',
  '1.250,00',
  '40.505',
  '-5',
  '+5',
  '4e2',
  '40 dollars',
  'abc',
  '$',
  '.',
  '1 250',
  '1,,250',
  ',250',
  '€40',
  '10,000,000.01',
  '99999999999999999999',
  '4O',
])('does not guess what %j means', (text) => {
  expect(readMoney(text)).toBeUndefined();
});

test('reads every amount that it writes', () => {
  for (let cents = 0; cents < 1_000_000_000; cents = cents * 2 + 37) {
    expect(readMoney(plainMoney(cents))).toBe(cents);
    expect(readMoney(money(cents))).toBe(cents);
  }
});

test('the largest amount is that of the API', () => {
  const document = readFileSync(new URL('../../api/openapi.json', import.meta.url), 'utf8');
  const price = /"priceCents": \{[^}]*?"maximum": (\d+)/.exec(document)?.[1];
  expect(Number(price)).toBe(1_000_000_000);
  expect(readMoney('10,000,000')).toBe(Number(price));
});

test('says what is wrong with an amount: how it is written, or that it is too much', () => {
  expect(moneyProblem('1,25')).toBe('Write it as 40 or 40.50.');
  for (const text of ['12345678', '$10,000,000.01', '99999999999999999999']) {
    expect(moneyProblem(text)).toBe('This is more than $10,000,000.');
  }
});

test('a teaser says nothing about its price, also when an answer has one by mistake', () => {
  expect(priceText({ state: 'coming_soon', cents: 42_000 })).toBe('Coming soon');
  expect(priceText({ state: 'ask', cents: null })).toBe('Ask me');
  expect(priceText({ state: 'amount', cents: 42_000 })).toBe('$420');
});

const card = {
  player: 'Marcus Vale',
  year: '2024-25',
  brand: 'Panini',
  setName: 'Prizm',
  insertName: '',
  cardNumber: '12',
  variation: '',
  parallel: '',
};
test('writes the name of a card in three lines, and never "base"', () => {
  expect(cardName({ card, slab: { grader: 'PSA', grade: '10' } })).toEqual({
    line1: 'Marcus Vale',
    line2: '2024-25 Panini Prizm #12',
    line3: '',
    spoken: 'Marcus Vale, 2024-25 Panini Prizm #12, PSA 10',
  });
  const special = {
    ...card,
    insertName: 'Fireworks',
    variation: 'Image Variation',
    parallel: 'Gold',
  };
  expect(cardName({ card: special, serial: '7/25' }).line3).toBe(
    'Fireworks · Image Variation · Gold · 7/25',
  );
  expect(
    cardName({ card: { ...card, brand: 'Topps', setName: 'Topps', cardNumber: '' } }).line2,
  ).toBe('2024-25 Topps');
  expect(cardName({ card: { ...card, player: 'Luka Dončić' } }).line1).toBe('Luka Dončić');
  expect(cardLine({ card: special })).toBe(
    '2024-25 Panini Prizm Fireworks Image Variation Gold #12',
  );
  expect(cardLine({ card })).toBe('2024-25 Panini Prizm #12');
});

test('and of a box, and of a slab that nobody has named yet', () => {
  const box = { brand: 'Topps', name: 'Chrome', year: '2025', boxType: 'hobby_box' as const };
  expect(cardName({ sealedProduct: box })).toMatchObject({
    line1: 'Topps Chrome',
    line2: '2025 · Hobby box',
  });
  expect(cardLine({ sealedProduct: box })).toBe('2025 · Hobby box');
  expect(cardName({ sealedProduct: { ...box, name: 'Topps Chrome' } }).line1).toBe('Topps Chrome');
  const slab = { grader: 'PSA', certNumber: '12345678', grade: null };
  expect(cardName({ card: null, sealedProduct: null, slab }).line1).toBe('PSA 12345678');
});

const NOW = Date.parse('2026-12-27T18:00:00Z');
const show = {
  id: 's',
  name: 'Dallas Card Show',
  startsAt: '2026-12-26T15:00:00Z',
  endsAt: '2026-12-28T23:00:00Z',
  timeZone: 'America/Chicago',
};
const later = { ...show, name: 'Austin Card Fair', startsAt: '2027-01-04T05:30:00Z' };
const booth = (tableNumber: string | null, at = show) => ({
  id: 'b',
  tableNumber,
  isConfirmed: true,
  show: at,
});
const place = (
  booths: ReturnType<typeof booth>[],
  more: { visibility?: 'live' | 'next_show' | 'teaser'; ships?: boolean; payments?: boolean } = {},
) => {
  const { visibility = 'live', ships = false, payments = false } = more;
  return placeText({ booths, visibility, ships }, NOW, payments);
};

test('says where a card is', () => {
  expect(place([booth('214')])).toBe('Booth 214');
  expect(place([booth('Lobby')])).toBe('Lobby');
  expect(place([booth(null)])).toBe('At Dallas Card Show, booth not known yet');
  // On the clock of the show it is still the day before.
  expect(place([booth('214', later)])).toBe('Austin Card Fair, Jan 3 · Booth 214');
  expect(place([booth(null, later)])).toBe('Austin Card Fair, Jan 3');
  expect(place([], { visibility: 'next_show' })).toBe('Next show, date not known yet');
  expect(place([])).toBe('Ask the seller where to see it');
  // Only the seller knows at which of the two it is, also when one of them is on.
  expect(place([booth('214'), booth('9')], { visibility: 'next_show' })).toBe(
    'At two shows. Ask the seller where it is.',
  );
});

test('says a word about shipping only while people can pay online', () => {
  expect(place([booth('214')], { ships: true, payments: true })).toBe('Booth 214 · Ships');
  expect(place([], { ships: true, payments: true })).toBe('Ships');
  expect(place([booth('214')], { ships: true })).toBe('Booth 214');
  expect(place([], { ships: true })).toBe('Ask the seller where to see it');
});

test('writes a booth as it is on the sign', () => {
  const booths = ['214', 'A12', '214-216', '533, 537', 'Lobby', 'B-12', '12-A', '12-A, 12-B'];
  expect(booths.map(tableText)).toEqual([
    'Booth 214',
    'Booth A12',
    'Booths 214-216',
    'Booths 533, 537',
    'Lobby',
    'Booth B-12',
    'Booth 12-A',
    'Booths 12-A, 12-B',
  ]);
});

test('says "booth" once, however somebody has typed it', () => {
  const shown = (typed: string) => tableText(cleanTableNumber(typed) ?? '');
  for (const typed of ['214', 'Booth 214', 'booth #214', 'Booth number 214', 'BOOTH: 214']) {
    expect(shown(typed)).toBe('Booth 214');
  }
  expect(shown('Booths 214-216')).toBe('Booths 214-216');
  // A name stays as it was typed, also one from before that says "table".
  for (const typed of [
    'Booth North 5',
    'Hall 2, Booth 14',
    'Hall 2, Table 14',
    'booth by door 3',
  ]) {
    expect(shown(typed)).toBe(typed);
  }
  expect(shown('North 5')).toBe('Booth North 5');
});

test('times are on the clock of the phone', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
  const now = at(27, 14).getTime();
  expect(timeText(at(27, 14, 47).toISOString(), now)).toBe('2:47 PM');
  expect(timeText(at(29, 14).getTime(), now)).toBe('Tue 2:00 PM');
  expect(timeText(at(10, 9, 5).getTime(), now)).toBe('Dec 10, 9:05 AM');
  expect(dayText(at(2, 12).getTime(), now)).toBe('Dec 2');
  expect(dayText(new Date(2025, 0, 2).getTime(), now)).toBe('Jan 2, 2025');
  expect(monthText('2026-12')).toBe('December 2026');
});

test('counts what is left', () => {
  const left = (seconds: number) => leftText(NOW + seconds * 1_000, NOW);
  expect([-5, 0, 45, 105, 720, 5 * 3_600, 3 * 86_400].map(left)).toEqual([
    '0:00',
    '0:00',
    '0:45',
    '1:45',
    '12 min',
    '5 h',
    '3 days',
  ]);
});

test('days and hours of a show are written as they come, on every phone', () => {
  expect(showDay('2026-01-03')).toBe('Sat, Jan 3');
  expect(['00:00', '09:00', '12:30', '17:05'].map(showHour)).toEqual([
    '12:00 AM',
    '9:00 AM',
    '12:30 PM',
    '5:05 PM',
  ]);
  expect(showDays([{ date: '2026-01-03' }, { date: '2026-01-04' }])).toBe(
    'Sat, Jan 3 to Sun, Jan 4',
  );
  expect(showDays([{ date: '2026-01-03' }])).toBe('Sat, Jan 3');
  expect(dateIn('Pacific/Honolulu', '2026-01-04T05:00:00Z')).toBe('2026-01-03');
});

test('says when a show is open, on its own clock', () => {
  const days = [
    {
      date: '2026-01-03',
      opens: '09:00',
      closes: '17:00',
      opensAt: '2026-01-03T19:00:00Z',
      closesAt: '2026-01-04T03:00:00Z',
    },
    {
      date: '2026-01-04',
      opens: '10:00',
      closes: '16:00',
      opensAt: '2026-01-04T20:00:00Z',
      closesAt: '2026-01-05T02:00:00Z',
    },
  ];
  const hawaii = { days, timeZone: 'Pacific/Honolulu' };
  const at = (moment: string) => openText(hawaii, Date.parse(moment));
  expect(at('2026-01-04T02:00:00Z')).toBe('Open today 9:00 AM to 5:00 PM');
  expect(at('2026-01-04T04:00:00Z')).toBe('Sun, Jan 4, 10:00 AM to 4:00 PM');
  expect(at('2026-01-05T04:00:00Z')).toBeUndefined();
});
