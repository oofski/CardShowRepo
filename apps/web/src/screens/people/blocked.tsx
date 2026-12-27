import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function Blocked() {
  return (
    <Frame title="Blocked people" back="/account">
      <Empty text="Not built yet" />
    </Frame>
  );
}
