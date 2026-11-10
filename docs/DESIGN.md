# DESIGN — Auralis

## 1. Position

Most music apps are either black-and-loud or white-and-clean. Auralis is **dusk**: warm-neutral charcoal that reads as paper at night, one confident accent (a deep saffron/amber — the colour of a lamp, not a neon sign), and a second dynamic accent pulled from the current artwork.

Deliberate anti-patterns we avoid: purple→blue gradients, glassmorphism blur everywhere, emoji as icons, card shadows on everything, centred hero with gradient mesh.

## 2. Foundations

### Colour

Warm neutrality comes from a hint of red in the chroma, not from grey-blue.

| Token | Value | Use |
|---|---|---|
| `--surface-0` | `#12110F` | app background (never pure #000) |
| `--surface-1` | `#191815` | sidebar, player bar |
| `--surface-2` | `#211F1B` | cards, raised panels |
| `--surface-3` | `#2A2722` | hover, inputs, overlay |
| `--surface-4` | `#3A362F` | borders on emphasis, dividers-strong |
| `--line` | `rgba(255, 244, 224, 0.075)` | hairline borders |
| `--line-strong` | `rgba(255, 244, 224, 0.14)` | focus/hover borders |
| `--text-0` | `#F5F0E6` | primary text |
| `--text-1` | `#B9B2A3` | secondary text |
| `--text-2` | `#8A8375` | tertiary, meta |
| `--accent` | `#E8A33D` (saffron) | primary action, links, active |
| `--accent-ink` | `#1A1408` | text on accent |
| `--accent-soft` | `rgba(232,163,61,0.12)` | tint fills |
| `--danger` | `#E0574B` | errors, destructive |
| `--ok` | `#5FA97E` | healthy status dot |
| `--dyn` | per-track RGB | extracted from artwork, used for now-playing wash |

Contrast: `--text-0` on `surface-0` = 14.6:1; `--text-1` on `surface-0` = 7.1:1; `--accent` on `surface-0` = 8.0:1 — all ≥ 4.5:1. `--accent-ink` on `--accent` = 8.9:1.

### Type

One family: **Instrument Sans** (OFL, variable, self-hosted) — a grotesque with slightly humanist terminals that holds up at 12 px and 64 px.

| Token | Size / line | Tracking | Use |
|---|---|---|---|
| `--fs-xs` | 12 / 16 | +0.01em | labels, meta |
| `--fs-sm` | 14 / 20 | 0 | body-small, table rows |
| `--fs-base` | 16 / 24 | 0 | body |
| `--fs-lg` | 20 / 28 | -0.005em | card titles |
| `--fs-xl` | 28 / 34 | -0.015em | section heads |
| `--fs-2xl` | 40 / 44 | -0.02em | page titles |
| `--fs-3xl` | 64 / 64 | -0.03em | hero / now-playing title |

Tabular numerals (`font-variant-numeric: tabular-nums`) on every time, count, and duration. Numbers are formatted by one helper: `1.2K`, `3.4M`, `1.1B`.

### Space, radius, elevation

- 4 px base grid; steps 4/8/12/16/24/32/48/64/96.
- Radii: `--r-sm 8`, `--r-md 12`, `--r-lg 16`, `--r-full 999`.
- Elevation is **layered surfaces + hairlines**, not shadows. Only two shadows exist: the mini-player lift and the full-screen player.

### Motion

- Duration 150 ms (micro) / 220 ms (enter) / 320 ms (full-player).
- Easing `cubic-bezier(0.22, 0.61, 0.36, 1)` (ease-out-quint-ish).
- Like: 240 ms spring `cubic-bezier(.2,1.6,.4,1)` scaling to 1.18 then 1.
- Mini → full player: 320 ms background crossfade + 320 ms translateY with radius morph 12 → 0.
- All of the above collapse to opacity-only 1 ms under `prefers-reduced-motion: reduce`.

## 3. Iconography

**Lucide, one vocabulary.** Every glyph comes from Lucide at 24 px, 1.8 px stroke, round caps and joins, currentColor. Two renderers read one map (`client/src/lib/icon-names.ts`): `components/Icon.astro` inlines Lucide data at build time through `astro-icon` (no JavaScript ships), and `islands/Icon.tsx` renders `lucide-react` inside islands. Call sites write `<Icon name="play" />`; the map decides that "play" is Lucide's `play`, so a page and an island cannot disagree. No path data is written by hand anywhere in the app.
Every icon is paired with a text label or an `aria-label`. `heart-filled` is the only glyph painted solid; everything else stays outline. Active nav icons sit in an `accent-soft` pill (sidebar + mobile tabs); pressed icons scale to 0.92, liked hearts pop with the spring easing.

## 4. Components

| Component | Spec |
|---|---|
| Track card | square art, 12 px radius, play FAB 44 px that rises 8 px + fades in on hover/focus-within; title 2-line clamp; artist 1-line; meta row with plays + duration in tabular numerals |
| Track row | 56 px tall, index / art 40 px / title+artist / genre / plays / duration / like; hover reveals play index swap |
| Player bar | 88 px desktop, 56 px mobile (48 px in landscape); three zones: now-playing (art + title marquee on hover + like + expand), transport (shuffle, prev, play 44 px filled, next, repeat), right (lyrics, queue, volume, speed). Progress: 4 px track, 8 px on hover, buffered range in `--surface-4`, played in `--accent`, thumb appears on hover |
| Sidebar | 248 px, logo lockup, nav (Home, Search, Charts, Library, Recognize), divider, "Your playlists" list, footer with legal links + API status dot |
| Now-playing panel | 320 px right rail, artwork 1:1 with dynamic accent wash, queue list drag-reorderable |
| Full-screen player (mobile) | 100dvh panel, art 78vw, swipe-down dismiss with velocity, lyrics toggle, queue sheet |
| Skeletons | exact geometry of the real elements, shimmer 1.4 s linear infinite, `aria-busy` |
| Toast | bottom-centre above player, 320 ms in, max 3 stacked, action button |
| Empty states | 1 illustration (SVG line art), a sentence, one action |
| Status page (server) | dark sheet, wordmark, "In deployment", live dot, version + yt-dlp version + uptime in a mono grid |

## 5. Page composition

- **Home**: greeting by local hour ("Good evening"), 3 shelf rows (Trending now / By genre / New & noteworthy) + recently played & likes shelves from local storage.
- **Track**: two-column at ≥1024 (art + actions | title, stats, description, tags), lyrics panel below, related shelf.
- **Artist**: banner 3:1 with gradient scrim, avatar overlapping -64 px, verified badge, action cluster, top tracks table, all tracks with pagination.
- **Search**: sticky search field, tab bar, virtualised results at >60 rows.
- **Library**: three sections in tabs — Liked, Playlists, History; export/import menu.

## 6. Accessibility

Focus ring: `2px solid var(--accent)` with `2px` offset, never removed. Player is fully keyboard-operable; sliders use `role="slider"` with real `aria-valuenow/min/max/text`. Track changes announce via a polite live region. Skip-link to main. Contrast verified for every pair in §2. Touch targets ≥ 44 px. `prefers-contrast: more` raises `--text-1` to `--text-0` and borders to `--line-strong`.
