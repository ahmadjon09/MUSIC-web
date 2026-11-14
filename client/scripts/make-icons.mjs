/**
 * Renders the app icons from scripts/icon.svg with a real browser, so the PNGs are
 * exactly what the SVG looks like and can be regenerated any time:
 *
 *     cd e2e && npm ci && cd .. && node scripts/make-icons.mjs
 *
 * `any` icons have rounded corners; `maskable` ones are full-bleed (the platform
 * crops them to a circle, squircle or rounded square) and the mark sits well inside
 * the safe zone, so no mask can clip it.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from '../e2e/launch.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const svg = readFileSync(join(root, 'scripts', 'icon.svg'), 'utf8');
const out = join(root, 'public', 'icons');
mkdirSync(out, { recursive: true });

const roundedAny = svg.replace('<rect width="32" height="32" fill="#12110f"/>', '<rect width="32" height="32" rx="7.5" fill="#12110f"/>').replace('<rect width="32" height="32" fill="url(#glow)"/>', '<rect width="32" height="32" rx="7.5" fill="url(#glow)"/>');
// The mark is 18 of 32 units across; scaling it to 0.9 keeps it comfortably inside the 80% maskable safe zone.
const maskable = svg.replace('<g fill="none"', '<g transform="translate(16 16) scale(0.9) translate(-16 -16)" fill="none"');

const jobs = [
  ['icon-192.png', roundedAny, 192, true],
  ['icon-512.png', roundedAny, 512, true],
  ['maskable-192.png', maskable, 192, false],
  ['maskable-512.png', maskable, 512, false],
  ['../apple-touch-icon.png', svg.replace('<g fill="none"', '<g transform="translate(16 16) scale(1.05) translate(-16 -16)" fill="none"'), 180, false], // iOS rounds the corners itself
];

const browser = await launch({ width: 512, height: 512, deviceScaleFactor: 1 });
try {
  const page = await browser.newPage();
  for (const [name, markup, size, transparent] of jobs) {
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><body style="margin:0;background:transparent">${markup.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`);
    const png = await page.screenshot({ type: 'png', omitBackground: transparent });
    writeFileSync(join(out, name), png);
    console.log(`wrote ${name} (${size}px, ${png.length} bytes)`);
  }
} finally {
  await browser.close();
}
