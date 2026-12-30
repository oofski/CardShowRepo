import type { ReactNode } from 'react';

import { stopTesting, testing } from '../world.ts';
import { Button } from './Button.tsx';
import { Empty } from './Empty.tsx';

/** In place of something that is not there. A test person may have a link that belongs to the real world. */
export function NotHere({ text, children }: { text: string; children?: ReactNode }) {
  if (testing() === undefined) return <Empty text={text}>{children}</Empty>;
  return (
    <Empty text="This is not in the test world.">
      <Button kind="main" onTap={() => stopTesting(location.pathname + location.search)}>
        Stop testing and open it
      </Button>
    </Empty>
  );
}
