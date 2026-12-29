import { expect, test } from 'vitest';

import { authText } from '../src/auth/texts.ts';
import { hiddenText, phoneText, readContact, typedOf } from '../src/screens/people/contact.ts';

const textOf = (code: string, isAdding?: boolean) => authText({ code }, isAdding);

/** Each refusal that the contract names, and the one that we make of two of them. */
test.each([
  [
    'otp_expired',
    'This code is not right, too old, or used already. Take the newest one, or ask for another.',
  ],
  ['over_request_rate_limit', 'Too many tries. Go on in 5 minutes.'],
  ['over_email_send_rate_limit', 'We cannot send another mail right now. Try again in a minute.'],
  ['over_sms_send_rate_limit', 'We cannot send text messages right now. Use your email.'],
  ['too_soon', 'A code may be on its way already. You can ask for another one in a minute.'],
  ['captcha_failed', 'We could not check that you are a person. Try again.'],
  ['phone_exists', 'This number belongs to another account. Sign in with it instead.'],
  ['email_exists', 'This email address belongs to another account. Sign in with it instead.'],
])('the sign-in server says %s', (code, text) => {
  expect(textOf(code)).toBe(text);
});

test('whoever adds a phone number is not sent back to their email', () => {
  for (const code of ['over_sms_send_rate_limit', 'sms_send_failed', 'phone_provider_disabled']) {
    expect(textOf(code)).toMatch(/Use your email\.$/);
    expect(textOf(code, true)).toBe('We cannot send text messages right now. Try again later.');
  }
  expect(textOf('otp_expired', true)).toBe(textOf('otp_expired'));
});

test('a test version that sends nothing never speaks of an email or of a message on its way', () => {
  const NOT_ONE_OF_THEM = 'This is not a test number, or its time is over. Nothing was sent.';
  const said = [
    [
      'otp_expired',
      'This code does not fit the number, or you waited too long. Type it again, or tap “Use another number”.',
    ],
    ['over_sms_send_rate_limit', 'Somebody used this number a moment ago. Try again in a minute.'],
    ['too_soon', 'You used this number a moment ago. Type its code, or try again in a minute.'],
    ['sms_send_failed', NOT_ONE_OF_THEM],
    ['phone_provider_disabled', 'Nobody can sign in with a phone number here yet.'],
  ] as const;
  for (const [code, text] of said) {
    for (const isAdding of [false, true]) expect(authText({ code }, isAdding, false)).toBe(text);
  }
  // The rest is the same.
  for (const code of ['over_request_rate_limit', 'phone_exists', 'offline', 'unexpected_failure']) {
    expect(authText({ code }, false, false)).toBe(textOf(code));
  }
});

test('a code that we do not know says nothing in the words of a developer', () => {
  expect(textOf('unexpected_failure')).toBe('That did not work. Try again.');
  expect(textOf('toString')).toBe('That did not work. Try again.');
});

test.each([
  ['2025550100', '+12025550100'],
  ['(202) 555-0100', '+12025550100'],
  ['1 202 555 0100', '+12025550100'],
  ['+1 202.555.0100', '+12025550100'],
  ['+44 1632 960961', '+441632960961'],
  ['555-0100', undefined],
  ['+1 555 0100', undefined],
  ['1025550100', undefined],
  ['+44', undefined],
  ['sam@example.com', undefined],
  ['', undefined],
])('the phone number %j', (typed, phone) => {
  expect(readContact('phone', typed)).toEqual(phone && { phone });
});

test.each([
  [' sam@example.com ', 'sam@example.com'],
  ['sam@example', undefined],
  ['sam example.com', undefined],
  ['sam@ex ample.com', undefined],
  ['2025550100', undefined],
])('the email address %j', (typed, email) => {
  expect(readContact('email', typed)).toEqual(email && { email });
});

test('a contact is shown so that its owner knows it, and nobody else', () => {
  expect(hiddenText({ email: 'jordan.lee@example.com' })).toBe('j***@example.com');
  expect(hiddenText({ phone: '+12025550100' })).toBe('the phone number that ends in 0100');
  expect(phoneText('12025550100')).toBe('(202) 555-0100');
  expect(phoneText('+441632960961')).toBe('+441632960961');
  // Back in the field it can be sent again.
  for (const to of [{ phone: '+12025550100' }, { phone: '+441632960961' }]) {
    expect(readContact('phone', typedOf(to))).toEqual(to);
  }
});
