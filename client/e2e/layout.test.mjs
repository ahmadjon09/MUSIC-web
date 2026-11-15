/**
 * Layout, measured. Every screen, at every required width, in both themes and on its side:
 * nothing may scroll sideways, nothing interactive may be smaller than a thumb (44×44),
 * and every sheet and dialog must fit the screen it opens on.
 */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { clippedLabels, fixtures, overflow, seed, settle, sleep, smallTargets, unevenGrids, visit, waitModals } from './helpers.mjs';

const SHOTS = process.env.SHOTS_DIR || '/tmp/browser-tools/shots';
mkdirSync(SHOTS, { recursive: true });

const PORTRAIT = ['360x740', '390x844', '412x915', '768x1024', '1024x768', '1440x900'];
const LANDSCAPE = { '740x360': { width: 740, height: 360, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, '844x390': { width: 844, height: 390, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, '915x412': { width: 915, height: 412, deviceScaleFactor: 2, isMobile: true, hasTouch: true } };
const ALL = { ...VIEWPORTS, ...LANDSCAPE };

// Collected before any test is declared: the routes below are built from real ids.
const data = await fixtures();
let browser;
before(async () => {
  browser = await launch(VIEWPORTS['390x844']);
});
after(async () => browser?.close());

const routes = () => [
  ['home', '/'],
  ['search', '/search'],
  ['results', '/search?q=lofi'],
  ['artists', '/search?q=lofi&type=artists'],
  ['playlists', `/search?q=evening&type=playlists`],
  ['listen', '/recognize'],
  ['library', '/library'],
  ['likes', '/library?tab=likes'],
  ['history', '/library?tab=history'],
  ['charts', '/charts'],
  ['genres', '/genres'],
  ['genre', '/genre/jazz'],
  ['track', `/track/${data.track.id}`],
  ['artist', `/artist/${data.artistId}`],
  ['playlist', `/playlist/${data.playlistId}`],
  ['mine', '/playlist/pl_demo'],
  ['empty-mine', '/playlist/pl_two'],
  ['profile', '/profile'],
  ['status', '/status'],
  ['about', '/about'],
  ['privacy', '/privacy'],
  ['terms', '/terms'],
  ['dmca', '/dmca'],
  ['not-found', '/this-page-does-not-exist'],
];

const MODALS = () => [
  ['player', '?modal=player'],
  ['queue', '?modal=queue'],
  ['lyrics', '?modal=lyrics'],
  ['track', `?modal=track.${data.track.id}`],
  ['add', `?modal=add.${data.track.id}`],
  ['new-playlist', '?modal=new-playlist'],
  ['auth-register', '?modal=auth.register'],
  ['auth-login', '?modal=auth.login'],
  ['search', '?modal=search'],
  ['theme', '?modal=theme'],
  ['speed', '?modal=speed'],
  ['share', `?modal=share.${data.track.id}`],
  ['install', '?modal=install'],
  ['confirm', '?modal=confirm.sign-out'],
  ['image', `?modal=image.${data.track.id}`],
];

async function session(viewportName, theme) {
  const viewport = ALL[viewportName];
  const { page, problems } = await newPage(browser, { viewport, theme });
  await seed(page, data);
  return { page, problems };
}

function screens(viewportName, theme, only) {
  describe(`${viewportName} · ${theme}`, () => {
    let page;
    let problems;
    before(async () => ({ page, problems } = await session(viewportName, theme)));
    after(async () => page?.close());

    for (const [name, path] of routes().filter(([n]) => !only || only.includes(n))) {
      it(`${name}: nothing scrolls sideways and every control is thumb-sized`, async () => {
        await visit(page, path);
        await sleep(450); // images, skeletons and the entrance animation settle
        await settle(page);
        const sideways = await overflow(page);
        const small = await smallTargets(page);
        const uneven = await unevenGrids(page);
        const clipped = await clippedLabels(page);
        await page.screenshot({ path: `${SHOTS}/${viewportName}-${theme}-${name}.png` });
        assert.deepEqual(sideways, [], `horizontal overflow on ${path}`);
        assert.deepEqual(small, [], `controls under 44×44 (or squeezed to nothing) on ${path}`);
        assert.deepEqual(uneven, [], `a grid that does not line up on ${path}`);
        assert.deepEqual(clipped, [], `a label that is cut off on ${path}`);
      });
    }

    for (const [name, query] of MODALS().filter(([n]) => !only || only.includes(`modal:${n}`))) {
      it(`modal ${name}: fits the screen, nothing is clipped, controls are thumb-sized`, async () => {
        await visit(page, `/library${query}`);
        await waitModals(page, query.includes('modal=player') || query.includes('modal=queue') ? 1 : 1);
        await sleep(500);
        const fit = await page.evaluate(() => {
          const panel = document.querySelector('.modal[data-state="open"] .modal-panel');
          const r = panel.getBoundingClientRect();
          const vw = document.documentElement.clientWidth;
          const vh = window.innerHeight;
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw, vh, sideways: panel.scrollWidth > panel.clientWidth + 1 };
        });
        const small = await smallTargets(page, '.modal[data-state="open"]');
        const uneven = await unevenGrids(page, '.modal[data-state="open"]');
        const clipped = await clippedLabels(page, '.modal[data-state="open"]');
        await page.screenshot({ path: `${SHOTS}/${viewportName}-${theme}-modal-${name}.png` });
        assert.deepEqual(uneven, [], `${name}: a grid that does not line up`);
        assert.deepEqual(clipped, [], `${name}: a label that is cut off`);
        assert.ok(fit.left >= -1 && fit.right <= fit.vw + 1, `${name}: panel spans ${fit.left}–${fit.right} of ${fit.vw}`);
        assert.ok(fit.top >= -1 && fit.bottom <= fit.vh + 1, `${name}: panel spans ${fit.top}–${fit.bottom} of ${fit.vh}`);
        assert.equal(fit.sideways, false, `${name}: content scrolls sideways inside the panel`);
        assert.deepEqual(small, [], `${name}: controls under 44×44`);
      });
    }
  });
}

describe('portrait phones, tablet and desktop: every screen, dark', () => {
  for (const vp of PORTRAIT) screens(vp, 'dark');
});
describe('light theme at the key widths', () => {
  for (const vp of ['360x740', '768x1024', '1440x900']) screens(vp, 'light');
});
describe('phones on their side', () => {
  for (const vp of Object.keys(LANDSCAPE)) screens(vp, 'dark', ['home', 'library', 'track', 'status', 'profile', 'listen', 'modal:player', 'modal:queue', 'modal:track', 'modal:auth-register', 'modal:search']);
});

describe('the player bar (tablet and desktop)', () => {
  const WIDTHS = [[768, 1024], [820, 1180], [915, 412], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]];
  for (const [width, height] of WIDTHS) {
    it(`${width}×${height}: the title can be read, the three parts do not overlap, nothing spills`, async () => {
      const { page } = await newPage(browser, { viewport: { width, height, deviceScaleFactor: 1, isMobile: width < 1024, hasTouch: width < 1024 } });
      try {
        await seed(page, data);
        await visit(page, '/');
        await page.waitForSelector('[role="group"][aria-label="Now playing"]', { visible: true, timeout: 8000 });
        await sleep(300);
        const m = await page.evaluate(() => {
          const bar = document.querySelector('[role="group"][aria-label="Now playing"]');
          // A DOMRect does not survive the trip out of the page (it arrives as {}), so copy what is read.
          const box = (c) => { const r = c.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; };
          const [left, centre, right] = [...bar.children].map(box);
          const columns = [...bar.children].map((c) => ({ scroll: c.scrollWidth, client: c.clientWidth }));
          const link = bar.querySelector('a')?.getBoundingClientRect();
          return { barWidth: bar.getBoundingClientRect().width, left, centre, right, columns, link: link ? { width: link.width, height: link.height } : null };
        });
        assert.ok(m.link && m.link.width >= 60, `the track title link is ${m.link?.width}px wide: it cannot be read`);
        assert.ok(m.left.right <= m.centre.left + 1, `the track and the transport overlap (${m.left.right} > ${m.centre.left})`);
        assert.ok(m.centre.right <= m.right.left + 1, `the transport and the buttons overlap (${m.centre.right} > ${m.right.left})`);
        assert.ok(m.centre.width <= 561, `the transport is ${m.centre.width}px wide: it should stop at 560`);
        m.columns.forEach((c, i) => assert.ok(c.scroll <= c.client + 1, `column ${i + 1} spills: ${c.scroll} > ${c.client}`));
        assert.deepEqual(await smallTargets(page, '[role="group"][aria-label="Now playing"]'), []);
        await page.screenshot({ path: `${SHOTS}/bar-${width}x${height}.png`, clip: { x: 0, y: height - 100, width, height: 100 } });
      } finally {
        await page.close();
      }
    });
  }
});
