'use client';
import { Brand } from '../look/Brand.tsx';
import { useServices } from '../services.tsx';
import { SideChip } from './Side.tsx';

/**
 * Only these pages of a phone show the logo, and only the style knows its address. So a phone without our service worker would
 * ask for it when one of them opens for the first time, perhaps without a connection. This file is there before. A test reads
 * it without a browser.
 */
if (typeof Image === 'function') {
  new Image().src = new URL('../../logo/logo-cobalt.svg', import.meta.url).href;
}

/** For the `top` of <Frame> on a phone, on the pages that begin in the menu and have no title there. */
export function PhoneTop() {
  const { appName } = useServices().app;
  return (
    <div className="phone-top">
      <Brand appName={appName} />
      <SideChip />
    </div>
  );
}
