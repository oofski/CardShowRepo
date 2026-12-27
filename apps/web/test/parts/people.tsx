import { Button } from '../../src/parts/Button.tsx';
import { Frame } from '../../src/parts/Frame.tsx';
import { usePhone } from '../../src/kept.ts';
import { AskForNews } from '../../src/screens/people/PhoneNews.tsx';

/** The question that other pages put below what somebody has just done. */
export function AskPage() {
  const [, setAsked] = usePhone('asked-for-news', undefined);
  return (
    <Frame title="Offer sent">
      <div className="narrow stack">
        <AskForNews after="offer" />
        <AskForNews after="want" />
        <Button onTap={() => setAsked(undefined)}>Ask me again</Button>
      </div>
    </Frame>
  );
}
