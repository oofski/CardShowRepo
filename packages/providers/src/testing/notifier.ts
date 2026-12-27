import { ProviderRefusedError, ProviderUnavailableError } from '../errors.ts';
import type { TextNotifier } from '../notifier.ts';

type Message = Parameters<TextNotifier['send']>[0];

export interface FakeNotifier {
  notifier: TextNotifier;
  /** What was sent, the first one first. */
  sent: Message[];
  /** refused: a clear no, such as an address that does not work any more. down: no clear answer. */
  mode: 'ok' | 'refused' | 'down';
}

/** Stands in for a service for emails or text messages. It keeps what it was given. */
export function createFakeNotifier(channel: TextNotifier['channel']): FakeNotifier {
  const fake: FakeNotifier = {
    sent: [],
    mode: 'ok',
    notifier: {
      channel,
      async send(message) {
        if (fake.mode === 'refused') throw new ProviderRefusedError(channel, 'no_such_address');
        if (fake.mode === 'down')
          throw new ProviderUnavailableError(channel, new Error('no answer'));
        fake.sent.push(message);
      },
    },
  };
  return fake;
}
