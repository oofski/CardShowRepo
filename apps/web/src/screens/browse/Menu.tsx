'use client';
import { createContext, type ReactNode, use, useState } from 'react';

import { Button, IconButton } from '../../parts/Button.tsx';
import type { IconName } from '../../parts/icons.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { testing } from '../../world.ts';

const Close = createContext(() => {});

/** What is needed now and then, behind three dots. `children`: a few of <Line>. They are only there while it is open. */
export function Menu({ children }: { children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <IconButton icon="more" label="More" onTap={() => setOpen(true)} />
      <Sheet title="More" isOpen={isOpen} onClose={close}>
        <div className="stack tight">
          <Close value={close}>{children}</Close>
        </div>
      </Sheet>
    </>
  );
}

interface LineProps {
  icon: IconName;
  needsConnection?: boolean;
  onTap?: () => unknown;
  href?: string;
  children: ReactNode;
}

export function Line({ icon, needsConnection = false, onTap, href, children }: LineProps) {
  const close = use(Close);
  if (href !== undefined) {
    return (
      <Button icon={icon} href={href}>
        {children}
      </Button>
    );
  }
  const tap = () => {
    close();
    return onTap?.();
  };
  return (
    <Button icon={icon} needsConnection={needsConnection} onTap={tap}>
      {children}
    </Button>
  );
}

/** The address of a page of ours, and nothing about whoever shares it. */
export async function sharePage({ name, path }: { name: string; path: string }): Promise<void> {
  const url = location.origin + path;
  if (typeof navigator.share === 'function') {
    // Before and after it, because the list of apps can cover the page.
    const warn = () => testing() && toast('This link only opens in testing mode.');
    warn();
    // They can also close the list of apps again.
    await navigator.share({ title: name, url }).catch(() => {});
    warn();
  } else {
    await navigator.clipboard.writeText(url);
    toast(`The link is copied.${testing() ? ' It only opens in testing mode.' : ''}`);
  }
}

/** The page that is open. */
export function Share({ name }: { name: string }) {
  return (
    <Line icon="share" onTap={() => sharePage({ name, path: location.pathname })}>
      Share
    </Line>
  );
}
