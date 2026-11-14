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
  await page.waitForSelector('button[aria-label^="Play "]', { timeout: 15000 });
  await page.click('button[aria-label^="Play "]');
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

export const centre = async (page, selector) => {
  const box = await (await page.waitForSelector(selector, { visible: true, timeout: 8000 })).boundingBox();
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
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.bottom < 0 || r.top > innerHeight * 4) continue;
      if (r.width < 43.5 || r.height < 43.5) {
        bad.push(`${el.tagName.toLowerCase()} ${Math.round(r.width)}×${Math.round(r.height)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)}"`);
      }
    }
    return bad;
  }, scope);
