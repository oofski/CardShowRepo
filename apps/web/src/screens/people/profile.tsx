import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function Profile() {
  return (
    <Frame title="My name" back="/account">
      <Empty text="Not built yet" />
    </Frame>
  );
}
