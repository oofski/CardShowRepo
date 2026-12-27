import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function Item() {
  return (
    <Frame title="My card" back="/inventory">
      <Empty text="Not built yet" />
    </Frame>
  );
}
