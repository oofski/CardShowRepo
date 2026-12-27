import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function NewShow() {
  return (
    <Frame title="New show" back="/admin">
      <Empty text="Not built yet" />
    </Frame>
  );
}
