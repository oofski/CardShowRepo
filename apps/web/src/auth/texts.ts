import type { AuthError } from './session.ts';

const NO_TEXTS = 'We cannot send text messages right now.';
const WRONG_CODE = 'This code is not right. Type the one that your app shows now.';

/** Why the sign-in server said no. Its own words are for developers. */
const TEXTS = new Map(
  Object.entries({
    // Also when it was the right one, and the first answer got lost.
    otp_expired:
      'This code is not right, too old, or used already. Take the newest one, or ask for another.',
    over_request_rate_limit: 'Too many tries. Go on in 5 minutes.', // supabase/config.toml
    over_email_send_rate_limit: 'We cannot send another mail right now. Try again in a minute.',
    over_sms_send_rate_limit: `${NO_TEXTS} Use your email.`,
    // Ours: the server calls it by one of the two names above, and ByCode.tsx knows better.
    too_soon: 'A code may be on its way already. You can ask for another one in a minute.',
    sms_send_failed: `${NO_TEXTS} Use your email.`,
    phone_provider_disabled: `${NO_TEXTS} Use your email.`,
    captcha_failed: 'We could not check that you are a person. Try again.',
    user_banned: 'This account is locked. Please write to us.',

    // Only for somebody who is signed in and adds a second contact.
    phone_exists: 'This number belongs to another account. Sign in with it instead.',
    email_exists: 'This email address belongs to another account. Sign in with it instead.',

    mfa_verification_failed: WRONG_CODE,
    mfa_verification_rejected: WRONG_CODE,
    mfa_challenge_expired: WRONG_CODE,
    mfa_factor_not_found: 'You have no authenticator app yet. Set it up first.',
    too_many_enrolled_mfa_factors: 'You have as many phones for codes as you can have.',

    offline: 'No connection. Try again when you are back online.',
    no_room:
      'This phone has no room to keep your sign-in. Delete old videos, for example, and try again. Your code is still good.',
  }),
);
/** Whoever adds a phone number has used their email already. */
const WHEN_ADDING = new Map(
  Object.entries({
    over_sms_send_rate_limit: `${NO_TEXTS} Try again later.`,
    sms_send_failed: `${NO_TEXTS} Try again later.`,
    phone_provider_disabled: `${NO_TEXTS} Try again later.`,
  }),
);
/** A test version sends nothing. The numbers and their codes stand at the sign-in server. */
const WHEN_TESTING = new Map(
  Object.entries({
    otp_expired:
      'This code does not fit the number, or you waited too long. Type it again, or tap “Use another number”.',
    over_sms_send_rate_limit: 'Somebody used this number a moment ago. Try again in a minute.',
    too_soon: 'You used this number a moment ago. Type its code, or try again in a minute.',
    // It wants to send a message only to the other ones, and has no service for that.
    sms_send_failed: 'This is not a test number, or its time is over. Nothing was sent.',
    phone_provider_disabled: 'Nobody can sign in with a phone number here yet.',
  }),
);

/**
 * For the person. `isAdding`: a second contact, and not the sign-in itself. `hasMailCodes`: as in the settings of the web
 * server.
 */
export function authText(
  { code }: Pick<AuthError, 'code'>,
  isAdding = false,
  hasMailCodes = true,
): string {
  const testing = hasMailCodes ? undefined : WHEN_TESTING.get(code);
  const adding = isAdding ? WHEN_ADDING.get(code) : undefined;
  return testing ?? adding ?? TEXTS.get(code) ?? 'That did not work. Try again.';
}
