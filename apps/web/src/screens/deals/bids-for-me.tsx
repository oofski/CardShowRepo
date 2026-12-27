import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function BidsForMe() {
  return (
    <Frame title="Bids for my cards" back="/inventory">
      <Empty text="Not built yet" />
    </Frame>
  );
}
