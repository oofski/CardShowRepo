'use client';
import { useState } from 'react';

import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { dayText } from '../../text/times.ts';
import { useIsHere } from '../../here.ts';

interface RatingSheetProps {
  sale: SaleDetail;
  isOpen: boolean;
  onClose: () => void;
}

export const starsText = (stars: number) => `${stars} ${stars === 1 ? 'star' : 'stars'}`;

/** Rates the other side of a sale, once. */
export function RatingSheet({ sale, isOpen, onClose }: RatingSheetProps) {
  return (
    <Sheet
      title={sale.you === 'buyer' ? 'Rate the seller' : 'Rate the buyer'}
      isOpen={isOpen}
      onClose={onClose}
    >
      <RatingForm sale={sale} onDone={onClose} />
    </Sheet>
  );
}

function RatingForm({ sale, onDone }: { sale: SaleDetail; onDone: () => void }) {
  const { id, you, ratings } = sale;
  const [stars, setStars] = useState<number>();
  const [comment, setComment] = useState('');
  const [isAsked, setAsked] = useState(false);
  const rate = useSend('POST /v1/sales/{saleId}/rating', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/sellers/{handle}/ratings'],
  });

  const isHere = useIsHere();

  async function send() {
    setAsked(true);
    if (stars === undefined) return;
    const said = comment.trim();
    const { answer } = await rate.send({
      path: { saleId: id },
      body: { stars, ...(said !== '' && { comment: said }) },
    });
    if (answer === undefined) return;
    toast('Thank you.');
    if (isHere.current) onDone();
  }
  const until = ratings.until === null ? '' : `, or on ${dayText(ratings.until, now())}`;
  return (
    <Form onSend={send} error={rate.error}>
      <div>
        <div className="star-buttons" role="group" aria-label="How was it?">
          {[1, 2, 3, 4, 5].map((one) => (
            <button
              key={one}
              type="button"
              aria-label={starsText(one)}
              aria-pressed={stars === one}
              className={stars !== undefined && one <= stars ? 'star on' : 'star'}
              onClick={() => setStars(one)}
            >
              <Icon name="star" />
            </button>
          ))}
        </div>
        {isAsked && stars === undefined && (
          <p className="problem" role="alert">
            Choose from one to five stars.
          </p>
        )}
      </div>
      <Field
        label="A few words (you can leave this empty)"
        isLong
        autoCapitalize="sentences"
        value={comment}
        onValue={setComment}
        problem={problemsOf(rate.error)('/comment')}
        hint={you === 'buyer' ? 'Everyone can read this.' : 'The buyer can read this.'}
      />
      <p className="muted">
        Others see it once both of you have rated{until}. It cannot be changed.
      </p>
      <Refused by={rate} onAgain={send} />
      <Button kind="main" isSubmit isBusy={rate.isSending} needsConnection>
        {stars === undefined ? 'Send' : `Send ${starsText(stars)}`}
      </Button>
    </Form>
  );
}
