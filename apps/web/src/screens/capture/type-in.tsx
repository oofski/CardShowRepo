import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function TypeIn() {
  return (
    <Frame title="New card" back="/sell">
      <Empty text="Not built yet" />
    </Frame>
  );
}
