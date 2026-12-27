'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';

import { ApiError } from '../../api/call.ts';
import { loadChanged } from '../../api/queries.ts';
import { otherText } from '../../api/refusals.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { NoPhoto } from '../../capture/shrink.ts';
import { Icon } from '../../parts/icons.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { evidenceText } from '../../text/states.ts';
import { sendEvidence } from './send-evidence.ts';

interface EvidenceProps {
  saleId: string;
  photos: SaleDetail['photos'];
  canAdd: boolean;
}

/**
 * The photos of a problem. A new one is taken now or comes from the phone, and goes out at once. It stays with the
 * sale, also when somebody stops here.
 */
export function Evidence({ saleId, photos, canAdd }: EvidenceProps) {
  const id = useId();
  const { call } = useServices();
  const queries = useQueryClient();
  const [isSending, setSending] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [noPhoto, setNoPhoto] = useState<NoPhoto>();
  const reload = () => loadChanged(queries, ['GET /v1/sales/{saleId}']);

  async function add(file: File) {
    setSending(true);
    setError(undefined);
    setNoPhoto(undefined);
    try {
      await sendEvidence(call, saleId, file);
    } catch (reason) {
      if (reason instanceof ApiError) setError(reason);
      else if (reason instanceof NoPhoto) setNoPhoto(reason);
      else throw reason;
    } finally {
      await reload();
      setSending(false);
    }
  }
  const shown = photos.flatMap(({ links }) =>
    links === null ? [] : [{ kind: 'other' as const, large: links.large }],
  );
  // The button says that one is on its way from here.
  const others = photos.filter(
    ({ links, status }) => links === null && !(isSending && status === 'waiting'),
  );
  return (
    <div className="evidence stack tight">
      {shown.length > 0 && (
        <Photos photos={shown} name="the problem" onBroken={() => run(reload)} />
      )}
      {others.map((photo) => (
        <Note
          key={photo.id}
          kind={photo.status === 'rejected' ? 'bad' : 'info'}
          text={evidenceText(photo)}
        />
      ))}
      {canAdd && (
        <div className="pick" aria-busy={isSending}>
          <input
            id={id}
            type="file"
            // Only so an iPhone hands over a JPEG and not its own format.
            accept="image/jpeg"
            disabled={isSending}
            onChange={({ target }) => {
              const [file] = target.files ?? [];
              target.value = ''; // so that the same photo can be chosen once more
              if (file !== undefined) run(() => add(file));
            }}
          />
          <label className="button second" htmlFor={id}>
            <Icon name="camera" />
            {isSending ? 'Sending the photo' : 'Add a photo'}
          </label>
        </div>
      )}
      {noPhoto && <Note kind="bad" text={otherText('photo', noPhoto.problem)} />}
      {error && <Refused by={{ route: error.route, error }} />}
    </div>
  );
}
