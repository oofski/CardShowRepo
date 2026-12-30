import { expect, it } from 'vitest';

import { isOfDomain } from '../src/index.ts';

const DOMAIN = 'dealt.example';

it.each(['pat@dealt.example', 'Pat.Rivera+cards@DEALT.Example', "o'neal@dealt.example"])(
  'takes %s for the domain dealt.example',
  (email) => {
    expect(isOfDomain(email, DOMAIN)).toBe(true);
  },
);

it.each([
  ['another domain', 'pat@example.com'],
  ['a domain below it', 'pat@mail.dealt.example'],
  ['one that ends in the same way', 'pat@notdealt.example'],
  ['one that begins in the same way', 'pat@dealt.example.evil.com'],
  ['the domain in front of the @', 'dealt.example@evil.com'],
  ['two @', 'pat@dealt.example@evil.com'],
  ['two @ the other way round', 'pat@evil.com@dealt.example'],
  ['quotes around an @', '"pat@evil.com"@dealt.example'],
  ['nobody', '@dealt.example'],
  ['no address', 'dealt.example'],
  ['nothing', ''],
  ['a dot at the end', 'pat@dealt.example.'],
  ['a space', 'pat@dealt.example '],
  ['a line after it', 'pat@dealt.example\n'],
  ['a second line', 'pat@evil.com\npat@dealt.example'],
  ['an "a" from Cyrillic', 'pat@de\u0430lt.example'],
  [
    'a letter that becomes a plain one when it is made small',
    'pat@dealt.example'.replace('l', '\u217c'),
  ],
  ['a sign that nobody sees', 'pat@dealt\u200b.example'],
  ['wide letters', 'pat@\uff44ealt.example'],
  ['another sign for the @', 'pat\uff20dealt.example'],
  ['another dot', 'pat@dealt\u3002example'],
  ['the way how a domain with other letters is written', 'pat@xn--delt-5cd.example'],
])('refuses %s', (_what, email) => {
  expect(isOfDomain(email, DOMAIN)).toBe(false);
});

it('is not led astray by a sign that becomes a plain letter', () => {
  // The sign for Kelvin is not a K, but toLowerCase() makes a k of it.
  expect('\u212a'.toLowerCase()).toBe('k');
  expect(isOfDomain('pat@k.example', 'k.example')).toBe(true);
  expect(isOfDomain('pat@\u212a.example', 'k.example')).toBe(false);
});
