/**
 * Draws the icons from the sign of the founder, apps/web/logo/mark-black.svg. `npm run icons`. The files are in the
 * repository.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const source = await readFile(at('../logo/mark-black.svg'), 'utf8');
/** The letter, and the card in it. */
const shapes = Array.from(source.matchAll(/ d="([^"]+)"/g), ([, shape]) => shape);
if (shapes.length !== 2) throw new Error('The sign has other parts than the letter and the card');

/** The sign goes from 12 to 92 and from 8 to 92. This is its middle. */
const MIDDLE = { x: 52, y: 50 };

/** A square with the sign in its middle. `side` is how long a side is, in the measure of the sign, which is 84 high. */
const draw = (side: number, { ground = '', style = '' } = {}) => {
  const [left, top] = [MIDDLE.x - side / 2, MIDDLE.y - side / 2];
  const square = `<rect x="${left}" y="${top}" width="${side}" height="${side}" fill="${ground}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${side} ${side}">${style}${ground && square}<path fill="#111" fill-rule="evenodd" d="${shapes.join(' ')}"/></svg>\n`;
};

// In a tab there is nothing behind the sign. On a dark one it is white, because nobody would see black there.
const style = '<style>@media (prefers-color-scheme: dark) { path { fill: #fff } }</style>';
await writeFile(at('../public/icons/mark.svg'), draw(88, { style }));

const PICTURES = [
  { name: 'mark-32', size: 32, side: 88 },
  // A phone puts black behind a picture that one can see through. So these have a white ground.
  { name: 'icon-192', size: 192, side: 132, ground: '#fff' },
  { name: 'icon-512', size: 512, side: 132, ground: '#fff' },
  { name: 'apple-touch-icon', size: 180, side: 132, ground: '#fff' },
  // Android cuts a circle out of this one. Only the inner 80% is safe.
  { name: 'icon-maskable-512', size: 512, side: 168, ground: '#fff' },
];
for (const { name, size, side, ground } of PICTURES) {
  await sharp(Buffer.from(draw(side, { ground })), { density: 600 })
    .resize(size, size)
    .png()
    .toFile(at(`../public/icons/${name}.png`));
}
