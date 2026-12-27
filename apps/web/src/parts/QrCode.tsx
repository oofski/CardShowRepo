'use client';
import { useEffect, useState } from 'react';

interface QrCodeProps {
  text: string;
  /** For whoever cannot see it. Say where the same stands in words. */
  label: string;
  className: string;
  /** For paper: with the white edge that a phone looks for, and good with a quarter of it dirty or behind something. */
  isForPaper?: boolean;
}

/** Drawn as one line of squares. What makes them is only loaded here, and without it the text next to it has to do. */
export function QrCode({ text, label, className, isForPaper = false }: QrCodeProps) {
  const [rows, setRows] = useState<boolean[][]>([]);
  useEffect(() => {
    let isOver = false;
    import('uqr').then(
      ({ encode }) => {
        const { data } = encode(text, isForPaper ? { ecc: 'Q', border: 4 } : { border: 0 });
        if (!isOver) setRows(data);
      },
      () => {},
    );
    return () => {
      isOver = true;
    };
  }, [text, isForPaper]);
  const size = rows.length || 1; // its room is there from the beginning, so that nothing jumps
  const squares = rows.flatMap((row, y) =>
    row.map((isDark, x) => (isDark ? `M${x} ${y}h1v1h-1z` : '')),
  );
  return (
    <svg className={className} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label}>
      <path d={squares.join('')} />
    </svg>
  );
}
