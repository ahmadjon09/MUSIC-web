/** Edge 1200x630 PNG OpenGraph card generator powered by @resvg/resvg-wasm. */
import { Resvg, initWasm } from '@resvg/resvg-wasm';

let initPromise = null;

async function ensureInit(wasmModule) {
  if (!initPromise) {
    initPromise = initWasm(wasmModule).catch((err) => {
      // If already initialized in this isolate, keep going; otherwise allow retry.
      if (!String(err).includes('Already initialized')) {
        initPromise = null;
        throw err;
      }
    });
  }
  await initPromise;
}

function escapeXml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function wrapLines(text, maxCharsPerLine, maxLines) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines - 1) {
        const rest = [current, ...words.slice(i + 1)].join(' ');
        if (rest.length > maxCharsPerLine) {
          lines.push(`${rest.slice(0, Math.max(1, maxCharsPerLine - 1)).trimEnd()}…`);
        } else {
          lines.push(rest);
        }
        return lines.slice(0, maxLines);
      }
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, maxLines);
}

export function bytesToDataUri(bytes, mime = 'image/jpeg') {
  if (!bytes || !bytes.byteLength) return '';
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    binary += String.fromCharCode(...view.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export function buildOgSvg({
  title = 'Music, everywhere',
  artist = 'KYUM',
  badge = 'FREE ONLINE MUSIC PLAYER',
  subtitle = '',
  siteLabel = 'KYUM.UZ',
  coverDataUri = '',
}) {
  const titleLines = wrapLines(title, 22, 3);
  const artistLines = wrapLines(artist, 34, 1);
  const subLines = subtitle ? wrapLines(subtitle, 48, 1) : [];

  const titleStartY = badge ? 172 : 142;
  const titleStep = 58;
  const titleTspans = titleLines
    .map((ln, idx) => `<text x="516" y="${titleStartY + idx * titleStep}" fill="#faf5ec" font-family="DejaVu Sans" font-size="46" font-weight="700">${escapeXml(ln)}</text>`)
    .join('\n  ');

  const artistY = Math.max(titleStartY + titleLines.length * titleStep + 14, 348);
  const artistSvg = artistLines.length
    ? `<text x="516" y="${artistY}" fill="#ded7c9" font-family="DejaVu Sans" font-size="29">${escapeXml(artistLines[0])}</text>`
    : '';
  const subSvg = subLines.length
    ? `<text x="516" y="${artistY + 46}" fill="#afa89a" font-family="DejaVu Sans" font-size="21">${escapeXml(subLines[0])}</text>`
    : '';

  const badgeText = badge ? badge.slice(0, 44).toUpperCase() : '';
  const badgeWidth = badgeText ? Math.min(620, badgeText.length * 11.4 + 34) : 0;
  const badgeSvg = badgeText
    ? `<rect x="516" y="76" width="${badgeWidth}" height="38" rx="19" fill="#e8a33d" fill-opacity="0.16" stroke="#e8a33d" stroke-opacity="0.68" stroke-width="1.5"/>
  <text x="533" y="101" fill="#f5c672" font-family="DejaVu Sans" font-size="16" font-weight="700">${escapeXml(badgeText)}</text>`
    : '';

  const coverBackdrop = coverDataUri
    ? `<image href="${coverDataUri}" x="0" y="0" width="1200" height="630" preserveAspectRatio="xMidYMid slice" opacity="0.22"/>`
    : '';

  const coverArt = coverDataUri
    ? `<defs>
    <clipPath id="coverClip"><rect x="60" y="72" width="408" height="408" rx="28"/></clipPath>
  </defs>
  <image href="${coverDataUri}" x="60" y="72" width="408" height="408" preserveAspectRatio="xMidYMid slice" clip-path="url(#coverClip)"/>`
    : `<rect x="60" y="72" width="408" height="408" rx="28" fill="#181612"/>
  <g fill="#e8a33d">
    <rect x="136" y="242" width="18" height="68" rx="9"/>
    <rect x="176" y="206" width="18" height="140" rx="9"/>
    <rect x="216" y="164" width="18" height="224" rx="9"/>
    <rect x="256" y="186" width="18" height="180" rx="9"/>
    <rect x="296" y="218" width="18" height="116" rx="9"/>
    <rect x="336" y="248" width="18" height="56" rx="9"/>
  </g>`;

  const footerRight = `${siteLabel} · LISTEN NOW`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <radialGradient id="g1" cx="24%" cy="48%" r="55%">
      <stop offset="0%" stop-color="#e8a33d" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0e0d0b" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="g2" cx="88%" cy="14%" r="45%">
      <stop offset="0%" stop-color="#e8a33d" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#0e0d0b" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#0e0d0b"/>
  ${coverBackdrop}
  <rect width="1200" height="630" fill="#0e0d0b" fill-opacity="0.62"/>
  <rect width="1200" height="630" fill="url(#g1)"/>
  <rect width="1200" height="630" fill="url(#g2)"/>
  <g fill="none" stroke="#e8a33d" stroke-opacity="0.14" stroke-width="1.5">
    <circle cx="264" cy="276" r="240"/>
    <circle cx="264" cy="276" r="295"/>
    <circle cx="264" cy="276" r="350"/>
  </g>
  <rect x="64" y="84" width="408" height="408" rx="28" fill="#000000" fill-opacity="0.52"/>
  ${coverArt}
  <rect x="60" y="72" width="408" height="408" rx="28" fill="none" stroke="#fff4e0" stroke-opacity="0.22" stroke-width="2"/>
  ${badgeSvg}
  ${titleTspans}
  ${artistSvg}
  ${subSvg}
  <line x1="60" y1="524" x2="1140" y2="524" stroke="#fff4e0" stroke-opacity="0.15" stroke-width="1"/>
  <rect x="60" y="546" width="42" height="42" rx="10" fill="#e8a33d"/>
  <g fill="#16130d">
    <rect x="68" y="561" width="3" height="12" rx="1.5"/>
    <rect x="74" y="556" width="3" height="22" rx="1.5"/>
    <rect x="80" y="553" width="3" height="28" rx="1.5"/>
    <rect x="86" y="557" width="3" height="20" rx="1.5"/>
    <rect x="92" y="561" width="3" height="12" rx="1.5"/>
  </g>
  <text x="116" y="576" fill="#faf5ec" font-family="DejaVu Sans" font-size="27" font-weight="700">KYUM</text>
  <text x="1140" y="574" text-anchor="end" fill="#b9b2a4" font-family="DejaVu Sans" font-size="18" font-weight="700">${escapeXml(footerRight)}</text>
</svg>`;
}

export async function renderOgPng(cardOptions, { wasmModule, fontBuffers }) {
  await ensureInit(wasmModule);
  const svg = buildOgSvg(cardOptions);
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontBuffers,
      loadSystemFonts: false,
      defaultFontFamily: 'DejaVu Sans',
    },
  });
  const rendered = resvg.render();
  return rendered.asPng();
}
