/**
 * Draws the icons of the app. `npm run icons`. The files are in the repository.
 *
 * A slab without letters, so another name for the app needs no new picture.
 */
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const folder = fileURLToPath(new URL('../public/icons/', import.meta.url));

const draw = (scale: number) => `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#111"/>
    <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
      <rect x="136" y="66" width="240" height="380" rx="26" fill="#e9ebee"/>
      <rect x="160" y="90" width="192" height="58" rx="6" fill="#fff"/>
      <rect x="176" y="112" width="96" height="14" rx="4" fill="#111"/>
      <rect x="306" y="106" width="30" height="26" rx="4" fill="#111"/>
      <rect x="160" y="166" width="192" height="256" rx="8" fill="#1d4ed8"/>
      <circle cx="256" cy="262" r="44" fill="#fff"/>
      <path d="M172 422c0-60 38-92 84-92s84 32 84 92z" fill="#fff"/>
    </g>
  </svg>`;

const ICONS = [
  { name: 'icon-192', size: 192, scale: 1 },
  { name: 'icon-512', size: 512, scale: 1 },
  // Android cuts a circle out of this one. Only the inner 80% is safe.
  { name: 'icon-maskable-512', size: 512, scale: 0.78 },
  { name: 'apple-touch-icon', size: 180, scale: 0.9 },
];

await mkdir(folder, { recursive: true });
for (const { name, size, scale } of ICONS) {
  await sharp(Buffer.from(draw(scale)))
    .resize(size, size)
    .png({ palette: true })
    .toFile(`${folder}${name}.png`);
}
