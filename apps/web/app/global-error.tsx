'use client';
import './globals.css';
import Broken from './error.tsx';

/** When not even the frame of the page can be drawn. Next shows this one instead of all of it, without its title. */
export default function GlobalError({ error }: { error: unknown }) {
  return (
    <html lang="en">
      <body>
        <title>This page did not open.</title>
        <Broken error={error} />
      </body>
    </html>
  );
}
