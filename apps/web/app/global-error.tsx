'use client';
import './globals.css';
import Broken from './error.tsx';

/** When not even the frame of the page can be drawn. Next shows this one instead of all of it. */
export default function GlobalError({ error }: { error: unknown }) {
  return (
    <html lang="en">
      <body>
        <Broken error={error} />
      </body>
    </html>
  );
}
