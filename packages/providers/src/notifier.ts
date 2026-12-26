/**
 * A service that reaches people while the app is closed. There is none yet (Q41): the worker gets an empty list,
 * and the news stays in the app.
 */
export interface Notifier {
  channel: 'push' | 'email' | 'sms';
  send: (message: {
    /** The same message again has the same key. */
    key: string;
    /** The address or the phone number. Never log it. */
    to: string;
    /** Anyone who sees the phone can read it, so it has no name, card or amount. */
    text: string;
    /** What the app opens. */
    path: string;
    /** After this long it is not worth sending any more. */
    validMinutes: number;
  }) => Promise<void>;
}
