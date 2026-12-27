'use client';
import { usePathname } from 'next/navigation';
import type { MouseEvent, ReactNode } from 'react';

/** Opens a screen without asking the server, so it also works in a hall without Wi-Fi. */
export function go(href: string): void {
  history.pushState(null, '', href);
  scrollTo(0, 0);
}
export function Link({ href, children }: { href: string; children: ReactNode }) {
  const path = usePathname();
  const open = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    go(href);
  };
  return (
    <a href={href} onClick={open} aria-current={path === href ? 'page' : undefined}>
      {children}
    </a>
  );
}
