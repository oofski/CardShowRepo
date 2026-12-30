import type { ReactNode } from 'react';

import { stopTesting, testing } from '../world.ts';
import { Button } from './Button.tsx';
import { Empty } from './Empty.tsx';

/**
 * In place of something that is not there. While testing nobody knows whether it was here, or whether somebody has followed
 * a link to something real.
 */
export function NotHere({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <Empty text={text}>
      {children}
      {testing() && (
        <>
          <p>It may also be something real, outside the test world.</p>
          <Button kind="second" onTap={() => stopTesting(location.pathname + location.search)}>
            Stop testing and open it
          </Button>
        </>
      )}
    </Empty>
  );
}
