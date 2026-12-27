import type { PushAddress } from './push.ts';

interface Message<Address> {
  /** The same message again has the same key. */
  key: string;
  /** An address or a phone number. Never log it. */
  to: Address;
  /** Anyone who sees the phone can read it, so it has no name, card or amount. */
  text: string;
  /** What the app opens. */
  path: string;
  /** After this long it is not worth sending any more. */
  validMinutes: number;
}

/** Refuses with "gone" when the phone does not exist any more. */
export interface PushNotifier {
  channel: 'push';
  send: (message: Message<PushAddress>) => Promise<void>;
}

/** An email or a text message. There is no service for them yet (Q41). */
export interface TextNotifier {
  channel: 'email' | 'sms';
  send: (message: Message<string>) => Promise<void>;
}

/** A service that reaches people while the app is closed. Without one the news stays in the app. */
export type Notifier = PushNotifier | TextNotifier;
