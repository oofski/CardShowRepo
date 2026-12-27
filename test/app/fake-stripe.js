// Takes the place of https://js.stripe.com in the tests, with the few parts that the app uses. The form is not in a frame,
// and in place of a number it asks what the card will do. person.ts brings the answer to the stand-in in host.ts.
(() => {
  /** @param {{ clientSecret: string }} options */
  const elements = ({ clientSecret }) => {
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Test card');
    for (const card of ['works', 'declined', 'needsBuyer', 'pending']) {
      select.append(new Option(card));
    }
    const listeners = new Map();
    const element = {
      mount: (place) => {
        (typeof place === 'string' ? document.querySelector(place) : place).append(select);
        setTimeout(() => listeners.get('ready')?.());
      },
      on: (kind, listener) => listeners.set(kind, listener),
      unmount: () => select.remove(),
      destroy: () => select.remove(),
    };
    return {
      create: () => element,
      getElement: () => element,
      submit: async () => ({}),
      update: () => {},
      send: () => window.sendToStripe({ clientSecret, card: select.value }),
    };
  };
  const refused = { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' };
  /** What our stand-in calls a payment, in the words of Stripe. */
  const words = { paid: 'succeeded', pending: 'processing' };

  window.Stripe = () => ({
    elements,
    confirmSetup: async ({ elements: form }) => ({ setupIntent: await form.send() }),
    confirmPayment: async ({ elements: form }) => {
      const status = words[(await form.send()).status];
      return status === undefined ? { error: refused } : { paymentIntent: { status } };
    },
  });
})();
