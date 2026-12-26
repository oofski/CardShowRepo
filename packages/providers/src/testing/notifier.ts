import { ProviderRefusedError, ProviderUnavailableError } from '../errors.ts';
import type { Notifier } from '../notifier.ts';

type Message = Parameters<Notifier['send']>[0];

export interface FakeNotifier {
  notifier: Notifier;
  /** What was sent, the first one first. */
  sent: Message[];
  /** refused: a clear no, such as an address that does not work any more. down: no clear answer. */
  mode: 'ok' | 'refused' | 'down';
}

/** Stands in for a service that reaches people while the app is closed. It keeps what it was given. */
export function createFakeNotifier(channel: Notifier['channel']): FakeNotifier {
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
