'use client';

/** Not built yet. The form of Stripe for a payment card. We never see its number. */
export function CardForm(_props: {
  /** From POST /me/payment-methods or POST /sales/{saleId}/pay. Never keep it. */
  clientSecret: string;
  kind: 'save' | 'pay';
  onDone: () => void;
}) {
  return <p>Not built yet</p>;
}
