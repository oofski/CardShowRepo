import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { useSettings } from '../../person.tsx';

/** For an address that is only there while people can pay online. It says nothing about what would be on it. */
export function PaymentsOff() {
  const isKnown = useSettings() !== undefined;
  return (
    <Frame title={isKnown ? 'Not at the moment' : ''} back="/deals">
      {isKnown ? (
        <Empty text="Nobody can pay online at the moment. You can still meet at the booth.">
          <Button kind="second" href="/cards">
            All cards
          </Button>
        </Empty>
      ) : (
        <Loading />
      )}
    </Frame>
  );
}
