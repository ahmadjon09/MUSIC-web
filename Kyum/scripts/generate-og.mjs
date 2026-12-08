#!/usr/bin/env node
/**
 * Bake every OpenGraph card and PWA icon into `public/` — at build time, with
 * zero Cloudflare Workers and zero network access.
 *
 *   node scripts/generate-og.mjs        (also runs as `prebuild`)
 *
 * Outputs:
 *   public/og/default.png + public/og/route-*.png   — fixed-route share cards
 *   public/og/genre-*.png                           — one card per genre page
 *   public/icons/icon-{192,512}.png, apple-touch-icon.png
 *
 * Entity pages (`/track/…`, `/artist/…`, `/playlist/…`) do NOT bake a card per
 * id — there are thousands and they change with cover art. Their `og:image`
 * points at the API's `/api/v1/og.png`, which renders the real cover server
 * side (FastAPI + Pillow, also workerless).
 *
 * Fonts: Inter, shipped inside `@expo-google-fonts/inter` (SIL OFL).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FONT_REGULAR = join(ROOT, "node_modules/@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf");
const FONT_BOLD = join(ROOT, "node_modules/@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf");
const FONT_BLACK = join(ROOT, "node_modules/@expo-google-fonts/inter/900Black/Inter_900Black.ttf");

const ACCENT = "#6d4aff";
const ACCENT_2 = "#0ea5e9";
const INK = "#f4f6fb";
const INK_2 = "#a7b0c5";

/** Keep in sync with `src/app/genre/[slug]/page.tsx`. */
const GENRES = {
  uzbek: "O'zbek musiqasi",
  pop: "Pop",
  lofi: "Lo-Fi",
  house: "House",
  techno: "Techno",
  hiphop: "Hip-Hop",
  electronic: "Elektron",
  ambient: "Ambient",
  chill: "Chill",
  jazz: "Jazz",
  rock: "Rock",
  rnb: "R&B",
  "drum-and-bass": "Drum & Bass",
};

/** Every fixed route gets its own card — see the matching `staticMeta` calls. */
const ROUTES = [
  ["home", "Kyum — musiqa", "O'zbek va jahon musiqasi: qidiruv, pleylistlar va mikslar"],
  ["charts", "Reytinglar", "Hozir trendy: eng ko'p eshitilayotgan treklar"],
  ["genres", "Janrlar", "Kayfiyatga qarab tanlang va tinglang"],
  ["search", "Qidiruv", "Trek, ijodkor va pleylist — bir necha soniyada"],
  ["library", "Kutubxonam", "Sevimlilar va tinglash tarixi bir joyda"],
  ["request", "Talab qilish", "Yoqqan qo'shiqni talab qiling"],
  ["login", "Kirish", "Hisobingizga kiring va davom ettiring"],
  ["register", "Ro'yxatdan o'tish", "Bepul hisob oching — kutubxona saqlanadi"],
  ["profile", "Profil", "Hisobingiz, e'tiboringiz va sozlamalaringiz"],
  ["player", "To'liq ekranli pleyer", "Nazorat, tezlik va navbat bitta ekranda"],
  ["queue", "Navbat", "Keyingi treklar sizning tartibingizda"],
  ["settings", "Sozlamalar", "Mavzu, sifat va hisob boshqaruvi"],
  ["terms", "Foydalanish shartlari", "Kyum qoidalari va cheklovlar"],
  ["privacy", "Maxfiylik siyosati", "Ma'lumotlaringiz nima uchun saqlanadi"],
];

function esc(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Greedy wrap against an estimated pixel width (Inter ≈ 0.56em average). */
function wrap(text, size, maxWidth) {
  const maxChars = Math.max(8, Math.floor(maxWidth / (size * 0.56)));
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function textBlock(lines, { x, y, size, fill, weight = 400, lineHeight = 1.18, anchor = "start" }) {
  return lines
    .map(
      (line, index) =>
        `<text x="${x}" y="${y + index * size * lineHeight}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(line)}</text>`,
    )
    .join("");
}

/** The 1200×630 share card. */
function cardSvg({ badge, title, subtitle }) {
  // The logo tile starts at x=860: keep every line inside x=60…820.
  const titleLines = wrap(title, 76, 750).slice(0, 2);
  const subtitleLines = wrap(subtitle, 34, 760).slice(0, 2);
  const titleY = subtitleLines.length ? 268 - (titleLines.length - 1) * 50 : 300;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0b0d13"/>
      <stop offset="1" stop-color="#121a2b"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${ACCENT}"/>
      <stop offset="1" stop-color="${ACCENT_2}"/>
    </linearGradient>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="70"/>
    </filter>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <circle cx="140" cy="80" r="240" fill="${ACCENT}" opacity="0.28" filter="url(#blur)"/>
  <circle cx="1120" cy="560" r="260" fill="${ACCENT_2}" opacity="0.22" filter="url(#blur)"/>
  <rect x="60" y="56" rx="18" height="44" width="${Math.max(120, badge.length * 14 + 44)}" fill="url(#accent)" opacity="0.9"/>
  <text x="82" y="85" font-size="22" font-weight="700" fill="#ffffff" letter-spacing="4">${esc(badge)}</text>
  ${textBlock(titleLines, { x: 60, y: titleY, size: 76, fill: INK, weight: 900, lineHeight: 1.12 })}
  ${textBlock(subtitleLines, { x: 60, y: titleY + titleLines.length * 86 + 28, size: 34, fill: INK_2, weight: 400 })}
  <rect x="60" y="540" width="72" height="6" rx="3" fill="url(#accent)"/>
  <text x="60" y="590" font-size="28" font-weight="700" fill="${INK_2}" letter-spacing="2">kyum.uz</text>
  <g transform="translate(860 165)">
    <rect width="280" height="280" rx="64" fill="url(#accent)"/>
    <rect x="6" y="6" width="268" height="268" rx="58" fill="none" stroke="#ffffff" stroke-opacity="0.35" stroke-width="3"/>
    <text x="140" y="196" font-size="170" font-weight="900" fill="#ffffff" text-anchor="middle">K</text>
  </g>
</svg>`;
}

/** PWA / favicon mark. */
function iconSvg(size) {
  const radius = Math.round(size * 0.22);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${ACCENT}"/>
      <stop offset="1" stop-color="${ACCENT_2}"/>
    </linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${radius}" fill="#0b0d13"/>
  <rect x="${size * 0.04}" y="${size * 0.04}" width="${size * 0.92}" height="${size * 0.92}" rx="${radius * 0.88}" fill="url(#g)"/>
  <text x="50%" y="${size * 0.72}" font-size="${size * 0.62}" font-weight="900" fill="#ffffff" text-anchor="middle" font-family="Inter, sans-serif">K</text>
</svg>`;
}

function render(svg, width) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: width },
    font: {
      fontFiles: [FONT_REGULAR, FONT_BOLD, FONT_BLACK],
      loadSystemFonts: false,
      defaultFontFamily: "Inter",
    },
  });
  return resvg.render().asPng();
}

async function main() {
  const ogDir = join(ROOT, "public/og");
  const iconDir = join(ROOT, "public/icons");
  await mkdir(ogDir, { recursive: true });
  await mkdir(iconDir, { recursive: true });

  const cards = [
    ["default", "KYUM", "O'zbek va jahon musiqasi", "Qidiruv, pleylistlar va avtomatik mikslar — bepul onlayn"],
    ...ROUTES.map(([slug, title, subtitle]) => [`route-${slug}`, "KYUM", title, subtitle]),
    ...Object.entries(GENRES).map(([slug, label]) => [`genre-${slug}`, "JANR", `${label} — treklar`, `${label}: reytinglar, mikslar va eng yaxshi treklar`]),
  ];

  for (const [name, badge, title, subtitle] of cards) {
    const png = render(cardSvg({ badge, title, subtitle }), 1200);
    await writeFile(join(ogDir, `${name}.png`), png);
  }

  for (const size of [192, 512]) {
    await writeFile(join(iconDir, `icon-${size}.png`), render(iconSvg(size), size));
  }
  await writeFile(join(iconDir, "apple-touch-icon.png"), render(iconSvg(180), 180));

  console.log(`og: ${cards.length} cards → public/og, icons → public/icons`);
}

main().catch((error) => {
  console.error("og generation failed:", error);
  process.exit(1);
});
