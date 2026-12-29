'use client';
import { askFor } from '../../api/needs.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { useMe } from '../../person.tsx';
import { AddCard } from '../capture/type-in.tsx';

/** One more card for the own collection: first its picture, and then what it is. */
export default function NewCollected() {
  const me = useMe();
  // It waits on the phone until the API takes it, and nobody should take pictures that then cannot go out.
  if (me?.verificationLevel === 0) return <ConfirmFirst />;
  return <AddCard hasPhotoFirst isForCollection />;
}

/** The sheet comes from the app, because hardly anybody needs it here. When it is done, this page shows the camera. */
function ConfirmFirst() {
  return (
    <Frame title="New card" back="/collection">
      <Empty text="First confirm that it is you. It takes a minute, only once, and other buyers and sellers do not see your number or email.">
        <Button kind="main" needsConnection onTap={() => askFor('confirm')}>
          Confirm it
        </Button>
      </Empty>
    </Frame>
  );
}
