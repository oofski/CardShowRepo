import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';

export default function Conversation() {
  return (
    <Frame title="Messages" back="/deals?tab=messages">
      <Empty text="Not built yet" />
    </Frame>
  );
}
