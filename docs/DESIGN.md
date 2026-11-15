# Design

## Position

Warm and quiet. Most music apps are either black-and-loud or white-and-clean; Auralis is
dusk and paper: a charcoal that reads as warm at night, an off-white that reads as paper by
day, and one confident accent, saffron. The music's own colour (the cover) does the rest.

Avoided on purpose: purple-to-blue gradients, glass everywhere, shadows on everything,
emoji as icons, a hero with a gradient headline.

## Tokens

All in `client/src/styles/tokens.css`, applied by one attribute on `<html>`.

| Role | Dark | Light |
| --- | --- | --- |
| Page | `#12110f` | `#faf7f2` |
| Surfaces 1–4 | `#191815` `#211f1b` `#2a2722` `#3a362f` | `#ffffff` `#f3efe7` `#e9e3d6` `#d9d1c0` |
| Text 0 / 1 / 2 | `#f5f0e6` `#c4bdae` `#a39c8d` | `#1c1a16` `#4a453b` `#655f52` |
| Accent fill / on-accent | `#e8a33d` / `#1a1408` | `#c47a10` / `#1a1408` |
| Accent as text | `#eab04f` | `#87500a` |
| Success / warning / danger | `#6fbf8f` `#e8b04a` `#f0776b` | `#176a3b` `#7d5200` `#b3261e` |

Every text colour is at least 4.5:1 on every surface it can sit on (tested), the accent
fill and the focus ring are at least 3:1 against the page, and the rendered result passes
an axe-core audit on every screen.

Scale: spacing is Tailwind's 4px scale; radii 8, 12, 16, 24; layers `header 20`, `nav 30`,
`player 40`, `scrim 60`, `sheet 70`, `fullscreen 80`, `toast 100`.
Type: the system font stack. Screen titles 28px/700, section titles 20px/700, body 15–16px,
metadata 12–13px. Inputs are 16px so iOS does not zoom.

## Layout

* **Phone** (under 768px): one column, a bottom tab bar (Home, Search, Listen, Library,
  Profile), the mini player docked above it. `100dvh`; safe-area insets pad the tab bar, the
  headers and every sheet; the bars step aside while a text field has the keyboard.
* **Tablet** (768px and up): an icon rail on the left and the player as a bar across the bottom.
* **Desktop** (1280px and up): the rail becomes a sidebar with your playlists.
* The document never scrolls; `<main>` does, so the player and sheets are never fighting
  the browser's own scrolling or pull-to-refresh.

## Touch

Every control is at least 44×44px (measured in every layout by the browser suite), with
the visible glyph often smaller. Rows are 64px tall so lists can be virtualised without a
layout shift. Sheets and the full-screen player swipe down; the mini player swipes up; most
screens pull down to refresh; a scrubber is draggable and fully keyboard operable.
Chrome has no text selection and no tap highlight; lyrics, descriptions and legal text
keep selection.

## Motion

Only `transform` and `opacity` move, so the compositor does the work. Sheets rise in
320ms, dialogs fade and scale in 220ms, pages fade up 6px in 220ms. `prefers-reduced-motion`
collapses everything to nothing. Skeletons use a moving sheen on a pseudo-element, and
every image sits in a fixed square, so nothing shifts when it arrives.

## Copy

Short and plain. Errors say what happened to the listener, not to the system ("The music
service is waking up"), always with a way to try again, and never show a code, an address
or a stack. Offline is a state with its own wording, not an error.
