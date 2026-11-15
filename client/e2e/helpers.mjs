/**
 * Helpers shared by the browser tests. Everything here looks at the page the way a
 * listener (or their browser) would: the address, the history stack, what is on screen.
 */
import { BASE } from './launch.mjs';

export { BASE };
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Two frames: whatever React was about to paint has painted. */
export const settle = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))).catch(() => undefined);

export async function visit(page, path) {
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle0', timeout: 45000 });
  await page.waitForSelector('#app', { timeout: 15000 });
  await settle(page);
}

/** Where the app is: address, position in history, and which modals are open. */
export const state = (page) =>
  page.evaluate(() => ({
    path: location.pathname + location.search,
    pathname: location.pathname,
    idx: history.state?.idx ?? null,
    modals: [...document.querySelectorAll('.modal[data-state="open"] [role="dialog"]')].map((d) => d.getAttribute('aria-label')),
    locked: document.documentElement.classList.contains('scroll-locked'),
    inert: document.getElementById('app')?.hasAttribute('inert') ?? false,
    url: location.href,
  }));

/**
 * Wait until nothing finite is animating. A sheet that is still sliding in is not where it
 * will be, so a check (or a finger) aimed at it would miss. Endless animations (a spinner,
 * a skeleton's shimmer) are ignored: they never finish.
 */
export const animationsDone = (page, timeout = 3000) =>
  page
    .waitForFunction(
      () => !document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime)),
      { timeout },
    )
    .catch(() => undefined);

/**
 * Wait until exactly `count` modals are open. For zero, also wait for the exit
 * animation to finish and the last modal to leave the page, so the check that follows
 * sees a settled screen.
 */
export async function waitModals(page, count, timeout = 4000) {
  await page.waitForFunction(
    (n) => document.querySelectorAll('.modal[data-state="open"]').length === n && (n > 0 || document.querySelectorAll('.modal').length === 0),
    { timeout },
    count,
  );
  await animationsDone(page);
  await settle(page);
}

/** The device Back button / back swipe: the same history traversal. Resolves once the address (or document) changed. */
export async function back(page) {
  const before = page.url();
  await page.evaluate(() => history.back()).catch(() => undefined); // leaving the app destroys the context
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    if (page.url() !== before) break;
    await sleep(40);
  }
  await sleep(120);
  await settle(page);
}

export const forward = async (page) => {
  await page.evaluate(() => history.forward());
  await sleep(250);
};

/** Put a track in the queue the way a listener does: search, tap a result. */
export async function startPlaying(page, query = 'lofi') {
  await visit(page, `/search?q=${encodeURIComponent(query)}`);
  await page.waitForSelector('[data-testid="play-row"]', { timeout: 15000 });
  await page.click('[data-testid="play-row"]');
  await page.waitForSelector('[role="group"][aria-label="Now playing"]', { timeout: 10000 });
  await settle(page);
}

/** Drag down with a finger from (x, y): what swiping a sheet away looks like. */
export async function swipeDown(page, x, y, distance = 260, steps = 8) {
  await page.touchscreen.touchStart(x, y);
  for (let i = 1; i <= steps; i += 1) {
    await page.touchscreen.touchMove(x, y + (distance * i) / steps);
    await sleep(16);
  }
  await page.touchscreen.touchEnd();
  await sleep(350);
}

/**
 * The middle of an element, once it has stopped moving: its box must be the same on two
 * frames in a row (a panel that is still easing into place reports where it is, not where
 * it is going).
 */
export const centre = async (page, selector) => {
  const element = await page.waitForSelector(selector, { visible: true, timeout: 8000 });
  let box = await element.boundingBox();
  for (let i = 0; i < 30; i += 1) {
    await settle(page);
    const next = await element.boundingBox();
    const still = next && box && ['x', 'y', 'width', 'height'].every((k) => Math.abs(next[k] - box[k]) < 0.5);
    box = next;
    if (still) break;
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
};

/** Any element whose right or bottom edge pokes outside the viewport (ignoring things meant to scroll sideways). */
export const overflow = (page) =>
  page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = [];
    if (document.documentElement.scrollWidth > vw + 1) out.push(`document scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
    const main = document.getElementById('main');
    if (main && main.scrollWidth > main.clientWidth + 1) out.push(`main scrolls sideways: ${main.scrollWidth} > ${main.clientWidth}`);
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('.hscroll, [aria-hidden="true"], .sr-only, .modal, svg')) continue;
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 || r.left < -1) out.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)} spans ${Math.round(r.left)}–${Math.round(r.right)} of ${vw}: "${(el.textContent || '').trim().slice(0, 30)}"`);
      if (out.length > 8) break;
    }
    return out;
  });

/** Interactive controls smaller than 44×44 CSS px. Inline links inside running text are exempt, as they are in WCAG. */
export const smallTargets = (page, scope = 'body') =>
  page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) ?? document.body;
    const selector = 'a[href], button, input:not([type=hidden]):not([type=file]), select, textarea, [role=button], [role=tab], [role=slider], [role=switch], [role=radio], [role=menuitem], [role=option], [tabindex="0"]';
    const bad = [];
    for (const el of root.querySelectorAll(selector)) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || el.closest('[inert], .sr-only, [aria-hidden="true"]')) continue;
      if (el.matches('.sr-only') || el.closest('.sr-only')) continue;
      // skip-link: only visible on focus
      if (el.getAttribute('href') === '#main') continue;
      const inlineInText = el.tagName === 'A' && style.display === 'inline' && el.closest('p, li, dd');
      if (inlineInText) continue;
      // Not rendered at all (it, or something around it, is display:none): nothing to measure.
      if (el.getClientRects().length === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        // Rendered, but squeezed to nothing. That is the worst small target there is: a
        // screen reader still finds it and a person cannot see it. (An unlabelled wrapper is not a control.)
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim();
        if (label) bad.push(`${el.tagName.toLowerCase()} collapsed to ${Math.round(r.width)}×${Math.round(r.height)} "${label.slice(0, 40)}"`);
        continue;
      }
      if (r.bottom < 0 || r.top > innerHeight * 4) continue;
      if (r.width < 43.5 || r.height < 43.5) {
        bad.push(`${el.tagName.toLowerCase()} ${Math.round(r.width)}×${Math.round(r.height)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`);
      }
    }
    return bad;
  }, scope);

/**
 * Grids whose items do not line up: in one column every item should be as wide as its
 * neighbours and fill its cell. A `<button>` as a grid item does not stretch by default, so a
 * row of tiles quietly turns into tiles as wide as their labels, a different width each.
 */
export const unevenGrids = (page, scope = 'body') =>
  page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) ?? document.body;
    const out = [];
    const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[inert]');
    for (const grid of root.querySelectorAll('*')) {
      const style = getComputedStyle(grid);
      if ((style.display !== 'grid' && style.display !== 'inline-grid') || !visible(grid)) continue;
      const tracks = style.gridTemplateColumns.split(' ').map(parseFloat).filter(Number.isFinite);
      if (tracks.length < 2) continue;
      const box = grid.getBoundingClientRect();
      const origin = box.left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth);
      const gap = parseFloat(style.columnGap) || 0;
      const starts = tracks.map((_, i) => origin + tracks.slice(0, i).reduce((a, b) => a + b + gap, 0));
      const items = [...grid.children].filter((c) => {
        const cs = getComputedStyle(c);
        return visible(c) && cs.position !== 'absolute' && cs.position !== 'fixed' && !cs.gridColumnEnd.includes('span') && !cs.gridColumnStart.includes('span');
      });
      const columns = new Map();
      const name = `${grid.tagName.toLowerCase()}.${String(grid.className).replace(/\s+/g, '.').slice(0, 40)}`;
      for (const item of items) {
        const r = item.getBoundingClientRect();
        if (r.width === 0) continue;
        const index = starts.findIndex((x) => Math.abs(x - r.left) < 2);
        if (index < 0) continue;
        // An item that reaches past the end of its first column spans several (`1 / -1`, an
        // explicit end line, a named area): it is not "in" that column, so it is not compared with it.
        if (r.right > starts[index] + tracks[index] + 2) continue;
        (columns.get(index) ?? columns.set(index, []).get(index)).push(r.width);
        const self = getComputedStyle(item).justifySelf;
        if (['auto', 'normal', 'stretch'].includes(self) && r.width < tracks[index] - 2) out.push(`${name}: an item is ${Math.round(r.width)}px wide in a ${Math.round(tracks[index])}px column`);
      }
      for (const [index, widths] of columns) {
        if (widths.length > 1 && Math.max(...widths) - Math.min(...widths) > 1.5) out.push(`${name}: column ${index + 1} holds items ${widths.map(Math.round).join(' / ')}px wide`);
      }
    }
    return [...new Set(out)];
  }, scope);

/**
 * Short labels of controls that are cut off (an ellipsis, or text spilling out). A long track
 * title may truncate; the word "Playlists" on a tab may not.
 */
export const clippedLabels = (page, scope = 'body') =>
  page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) ?? document.body;
    const out = [];
    for (const el of root.querySelectorAll('[role=tab], [role=radio], [role=switch], [role=menuitem], [role=option], button')) {
      if (el.getClientRects().length === 0 || el.closest('[inert], .sr-only, [aria-hidden="true"]')) continue;
      const text = (el.textContent || '').trim();
      if (!text || text.length > 20) continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.getAttribute('role') || 'button'} "${text}" is cut off (${el.scrollWidth} > ${el.clientWidth}px)`);
    }
    return out;
  }, scope);

/**
 * Real content to drive the app with: tracks, an artist and a playlist from the live API, plus a
 * library and a queue to seed the browser with, so every screen is seen the way a returning listener sees it.
 */
export async function fixtures() {
  const session = await (await fetch(`${BASE}/api/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
  const get = async (path) => (await fetch(`${BASE}${path}`, { headers: { 'X-Session-Token': session.token } })).json();
  const lofi = (await get('/api/v1/search?q=lofi&type=tracks&limit=24')).items;
  const jazz = (await get('/api/v1/search?q=jazz&type=tracks&limit=12')).items;
  const tracks = [...lofi, ...jazz];
  const track = tracks[0];
  const playlists = (await get('/api/v1/search?q=evening&type=playlists')).items;
  const now = Date.now();
  const library = {
    liked: tracks.slice(0, 8),
    likedAt: Object.fromEntries(tracks.slice(0, 8).map((t, i) => [t.id, now - i * 60_000])),
    playlists: [{ id: 'pl_demo', name: 'Road trip', trackIds: tracks.slice(8, 14).map((t) => t.id), createdAt: now, updatedAt: now }, { id: 'pl_two', name: 'A playlist with a really rather long name that has to wrap or truncate', trackIds: [], createdAt: now, updatedAt: now }],
    history: tracks.slice(4, 14).map((t, i) => ({ id: t.id, at: now - i * 3_600_000 })),
    tracks: Object.fromEntries(tracks.map((t) => [t.id, t])),
    searches: ['lofi', 'jazz piano'],
  };
  const player = { queue: tracks.slice(0, 10), savedAt: now, index: 1, position: 30, volume: 0.85, muted: false, repeat: 'off', shuffle: false, rate: 1, autoplay: true, originLabel: 'Search: lofi', originHref: '/search?q=lofi' };
  return { track, artistId: track.artist.id, playlistId: playlists[0]?.id ?? '9001', tracks, library, player };
}

/** Make the next page load start with this library and queue already saved, as for someone who has used the app before. */
export async function seed(page, data, { queue = true } = {}) {
  await page.evaluateOnNewDocument(
    (lib, player, withQueue) => {
      if (localStorage.getItem('seeded')) return; // only once per browser profile
      localStorage.setItem('auralis.library.v1', JSON.stringify(lib));
      if (withQueue) localStorage.setItem('auralis.player.v1', JSON.stringify(player));
      localStorage.setItem('seeded', '1');
    },
    data.library,
    data.player,
    queue,
  );
}

/**
 * Replace what is in a field, the way a person does it: select everything, then type. (A triple
 * click does not select the text of a password field here, so typing after one appends.)
 */
export async function replaceText(page, selector, text) {
  await page.focus(selector);
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyA');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type(selector, text);
}

/** Click a visible element; waits for it to exist and be on screen. */
export async function click(page, selector) {
  await page.waitForSelector(selector, { visible: true, timeout: 10000 });
  await page.click(selector);
  await sleep(120);
}

/** Click the first visible element matching `selector` whose text contains `text`. */
export async function clickText(page, selector, text) {
  await page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((e) => e.textContent.trim().includes(t) && e.getBoundingClientRect().height > 0), { timeout: 10000 }, selector, text);
  await page.evaluate((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t) && e.getBoundingClientRect().height > 0).click(), selector, text);
  await sleep(150);
}

export const waitToast = (page, text, timeout = 8000) =>
  page.waitForFunction((t) => document.querySelector('[aria-label="Notifications"]')?.textContent.includes(t), { timeout }, text);

export const bodyText = (page) => page.evaluate(() => document.body.innerText);

/** Words that must never reach a listener, whatever went wrong. */
export const TECHNICAL = /\b(TypeError|ReferenceError|SyntaxError|stack trace|exception|undefined|NaN|\[object|ECONN|ERR_[A-Z_]+|HTTP \d{3}|status 5\d\d|upstream_|network_error|request_failed|Internal Server Error)\b/i;

/** Wait for a modal's own content (the sheet's code loads on demand, and shows a spinner meanwhile). */
export const modalReady = (page, label) =>
  page.waitForSelector(`.modal[data-state="open"] [role="dialog"][aria-label="${label}"] :is(h2, h3, input, button, [role=menuitem], [role=radio], [role=slider])`, { timeout: 10000 });
