import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function Waiting() {
  return (
    <Frame title="Waiting" back="/inventory">
      <Empty text="Not built yet" />
    </Frame>
  );
}
