/**
 * What makes it an app rather than a web page: installable, offline, themed before first
 * paint, controllable from the lock screen, and respectful of the phone it runs on.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS, BASE } from './launch.mjs';
import { back, fixtures, seed, settle, sleep, startPlaying, state, visit, waitModals } from './helpers.mjs';

const data = await fixtures();
let browser;
before(async () => (browser = await launch(VIEWPORTS['390x844'])));
after(async () => browser?.close());

const fresh = async (options = {}) => {
  const { page, problems } = await newPage(browser, { viewport: VIEWPORTS['390x844'], ...options });
  return { page, problems, done: () => page.close() };
};

/** Width and height of a PNG from its header, so an icon's real size is checked, not just that it exists. */
const pngSize = (buffer) => ({ width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) });

describe('the web app manifest', () => {
  it('describes an installable standalone app with proper icons', async () => {
    const response = await fetch(`${BASE}/manifest.webmanifest`);
    assert.equal(response.status, 200);
    const manifest = await response.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url.split('?')[0], '/');
    assert.equal(manifest.scope, '/');
    assert.ok(manifest.name && manifest.short_name && manifest.short_name.length <= 12, 'a short name that fits under an icon');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
    assert.ok(manifest.shortcuts?.length >= 3, 'home-screen shortcuts');

    const purposes = (size, purpose) => manifest.icons.filter((i) => i.sizes === size && i.purpose === purpose);
    for (const [size, purpose] of [['192x192', 'any'], ['512x512', 'any'], ['192x192', 'maskable'], ['512x512', 'maskable']]) {
      assert.equal(purposes(size, purpose).length, 1, `needs a ${size} ${purpose} icon`);
    }
    for (const icon of manifest.icons.filter((i) => i.type === 'image/png')) {
      const res = await fetch(`${BASE}${icon.src}`);
      assert.equal(res.status, 200, icon.src);
      assert.equal(res.headers.get('content-type'), 'image/png', icon.src);
      const { width, height } = pngSize(Buffer.from(await res.arrayBuffer()));
      const [w, h] = icon.sizes.split('x').map(Number);
      assert.deepEqual({ width, height }, { width: w, height: h }, `${icon.src} must really be ${icon.sizes}`);
    }
  });

  it('is linked from the page, with a toolbar colour for light and dark and an iOS icon', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/');
      const head = await page.evaluate(() => ({
        manifest: document.querySelector('link[rel=manifest]')?.getAttribute('href'),
        appleIcon: document.querySelector('link[rel=apple-touch-icon]')?.getAttribute('href'),
        viewport: document.querySelector('meta[name=viewport]')?.getAttribute('content'),
        themeColors: [...document.querySelectorAll('meta[name=theme-color]')].map((m) => [m.getAttribute('content'), m.getAttribute('media')]),
        standalone: document.querySelector('meta[name=mobile-web-app-capable]')?.getAttribute('content'),
        lang: document.documentElement.lang,
        title: document.title,
      }));
      assert.equal(head.manifest, '/manifest.webmanifest');
      assert.equal((await fetch(`${BASE}${head.appleIcon}`)).status, 200);
      assert.match(head.viewport, /viewport-fit=cover/, 'draw under the notch and home indicator, and pad with safe-area insets');
      assert.match(head.viewport, /width=device-width/);
      assert.ok(!/user-scalable=no|maximum-scale=1\b/.test(head.viewport), 'pinch-zoom must stay available');
      assert.ok(head.themeColors.length >= 1);
      assert.equal(head.standalone, 'yes');
      assert.equal(head.lang, 'en');
      assert.ok(head.title.length > 5);
    } finally {
      await done();
    }
  });
});

describe('light and dark with no flash', () => {
  async function firstPaint(browserTheme, stored) {
    const { page, done } = await fresh({ theme: browserTheme });
    try {
      await page.evaluateOnNewDocument((value) => {
        if (value) localStorage.setItem('auralis.theme', value);
        else localStorage.removeItem('auralis.theme'); // nothing stored: the device decides
        window.__paint = {};
        const read = () => ({ theme: document.documentElement.dataset.theme, background: getComputedStyle(document.documentElement).backgroundColor, scheme: document.documentElement.style.colorScheme });
        document.addEventListener('DOMContentLoaded', () => (window.__paint.dcl = read()));
        requestAnimationFrame(() => (window.__paint.raf = read()));
      }, stored);
      await page.goto(`${BASE}/`, { waitUntil: 'networkidle0' });
      return await page.evaluate(() => window.__paint);
    } finally {
      await done();
    }
  }

  it('paints the stored light palette on the first frame even when the device is dark', async () => {
    const paint = await firstPaint('dark', 'light');
    assert.equal(paint.dcl.theme, 'light');
    assert.equal(paint.raf.theme, 'light', 'the first frame must already be light');
    assert.equal(paint.raf.background, 'rgb(250, 247, 242)');
    assert.equal(paint.raf.scheme, 'light');
  });

  it('paints the stored dark palette when the device is light', async () => {
    const paint = await firstPaint('light', 'dark');
    assert.equal(paint.raf.theme, 'dark');
    assert.equal(paint.raf.background, 'rgb(18, 17, 15)');
  });

  it('follows the device on the first frame when nothing is stored', async () => {
    assert.equal((await firstPaint('light', null)).raf.theme, 'light');
    assert.equal((await firstPaint('dark', null)).raf.theme, 'dark');
  });

  it('can be switched by hand, updates the browser toolbar colour, and is remembered', async () => {
    const { page, done } = await fresh({ theme: 'dark' });
    try {
      await visit(page, '/profile');
      await page.evaluate(() => [...document.querySelectorAll('main button')].find((b) => b.textContent.includes('Appearance')).click());
      await waitModals(page, 1);
      await page.waitForSelector('.modal [role=radio]'); // the sheet's code loads on demand
      await page.evaluate(() => [...document.querySelectorAll('.modal [role=radio]')].find((r) => r.textContent.trim().startsWith('Light')).click()); // not includes(): "Match my device" has Light in its hint
      await sleep(400);
      const now = await page.evaluate(() => ({ theme: document.documentElement.dataset.theme, bar: [...document.querySelectorAll('meta[name=theme-color]')].map((m) => m.getAttribute('content')), stored: localStorage.getItem('auralis.theme'), checked: [...document.querySelectorAll('.modal [role=radio]')].filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent.trim().slice(0, 12)) }));
      assert.equal(now.theme, 'light');
      assert.deepEqual(now.bar, ['#faf7f2']);
      assert.equal(now.stored, 'light');
      assert.equal(now.checked.length, 1);
      await page.reload({ waitUntil: 'networkidle0' });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light', 'the choice must survive a reload');
    } finally {
      await done();
    }
  });
});

describe('service worker and offline', () => {
  it('installs, precaches the app, and controls the page after a reload', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload({ waitUntil: 'networkidle0' });
      const info = await page.evaluate(async () => ({
        scope: (await navigator.serviceWorker.getRegistration())?.scope,
        controlled: Boolean(navigator.serviceWorker.controller),
        caches: await caches.keys(),
        precached: (await (await caches.open((await caches.keys()).find((k) => k.includes('precache')))).keys()).length,
      }));
      assert.equal(info.scope, `${BASE}/`);
      assert.equal(info.controlled, true);
      assert.ok(info.caches.some((k) => k.includes('precache')));
      assert.ok(info.precached > 30, `the whole app should be precached, found ${info.precached} files`);
    } finally {
      await done();
    }
  });

  it('opens with no network at all, on any screen, and says plainly that it is offline', async () => {
    const { page, problems, done } = await fresh();
    try {
      await seed(page, data, { queue: false });
      await visit(page, '/library?tab=likes');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload({ waitUntil: 'networkidle0' });
      await sleep(500);

      await page.setOfflineMode(true);
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForSelector('#app', { timeout: 15000 });
      await sleep(900);
      const text = await page.evaluate(() => document.body.innerText);
      assert.match(text, /offline/i, 'the offline banner');
      assert.equal(await page.evaluate(() => document.querySelectorAll('[role=listitem]').length > 0), true, 'the saved library must still show offline');

      // Another screen, reached by a deep link, still opens from the cached shell.
      await page.goto(`${BASE}/profile`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#app');
      assert.match(await page.evaluate(() => document.querySelector('h1')?.textContent ?? ''), /Profile/);

      // Something that needs the network says so in plain words, never in technical ones.
      await page.goto(`${BASE}/search?q=something-new`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#app');
      await sleep(2500);
      const body = await page.evaluate(() => document.body.innerText);
      assert.match(body, /offline|connection/i);
      assert.doesNotMatch(body, /\b(fetch|TypeError|network_error|ERR_|502|500|undefined|NaN)\b/i, 'no technical text, ever');
      await page.setOfflineMode(false);
      void problems;
    } finally {
      await done();
    }
  });

  it('recovers by itself when the connection comes back', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/');
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.setOfflineMode(true);
      await sleep(400);
      assert.match(await page.evaluate(() => document.body.innerText), /offline/i);
      await page.setOfflineMode(false);
      await sleep(600);
      assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /You're offline/i, 'the banner must clear on reconnect');
    } finally {
      await done();
    }
  });
});

describe('lock screen and notification controls', () => {
  it('registers every transport control, shows the track and its cover, and obeys the buttons', async () => {
    const { page, done } = await fresh();
    try {
      await page.evaluateOnNewDocument(() => {
        window.__actions = {};
        const original = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
        navigator.mediaSession.setActionHandler = (action, handler) => {
          window.__actions[action] = handler;
          return original(action, handler);
        };
      });
      await startPlaying(page);
      await sleep(1500);
      const info = await page.evaluate(() => ({
        actions: Object.keys(window.__actions).filter((a) => window.__actions[a]),
        title: navigator.mediaSession.metadata?.title,
        artist: navigator.mediaSession.metadata?.artist,
        covers: navigator.mediaSession.metadata?.artwork.length,
        coverSrc: navigator.mediaSession.metadata?.artwork[0]?.src,
        state: navigator.mediaSession.playbackState,
      }));
      for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto', 'seekbackward', 'seekforward']) {
        assert.ok(info.actions.includes(action), `the lock screen needs a handler for ${action}`);
      }
      assert.ok(info.title && info.artist, 'title and artist on the lock screen');
      assert.ok(info.covers >= 3, 'cover at several sizes');
      assert.match(info.coverSrc, /^blob:/, 'the cover is handed over as a blob, which the OS can always read');
      assert.equal(info.state, 'playing');

      await page.evaluate(() => window.__actions.pause());
      await sleep(300);
      assert.equal(await page.evaluate(() => window.__auralis_audio__.paused), true, 'the lock screen pause button must pause');
      await page.evaluate(() => window.__actions.play());
      await sleep(300);
      assert.equal(await page.evaluate(() => window.__auralis_audio__.paused), false);
      const before = await page.evaluate(() => window.__auralis_audio__.currentTime);
      await page.evaluate(() => window.__actions.seekto({ seekTime: 20 }));
      await sleep(500);
      assert.ok((await page.evaluate(() => window.__auralis_audio__.currentTime)) >= 19, `seekto should jump (was ${before})`);
      const title = info.title;
      await page.evaluate(() => window.__actions.nexttrack());
      await page.waitForFunction((t) => navigator.mediaSession.metadata?.title !== t, { timeout: 8000 }, title);
    } finally {
      await done();
    }
  });
});

describe('behaves on a real phone', () => {
  it('fills exactly the visible height and never scrolls the document itself (dvh, not vh)', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/charts');
      const sizes = await page.evaluate(() => ({ app: document.getElementById('app').getBoundingClientRect().height, inner: innerHeight, docScroll: document.scrollingElement.scrollHeight, docClient: document.scrollingElement.clientHeight, bodyOverflow: getComputedStyle(document.body).overflow }));
      assert.equal(Math.round(sizes.app), sizes.inner);
      assert.ok(sizes.docScroll <= sizes.docClient + 1, 'the page itself must not scroll: only <main> does');
      assert.equal(sizes.bodyOverflow, 'hidden');
    } finally {
      await done();
    }
  });

  it('pads for the notch and the home indicator', async () => {
    const { page, done } = await fresh();
    try {
      await seed(page, data);
      await visit(page, '/');
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--sat', '47px');
        document.documentElement.style.setProperty('--sab', '34px');
      });
      await sleep(200);
      const m = await page.evaluate(() => {
        const tab = document.querySelector('nav.tabbar').getBoundingClientRect();
        const mini = document.querySelector('[role=group][aria-label="Now playing"]').getBoundingClientRect();
        const h1 = document.querySelector('main h1').getBoundingClientRect();
        return { tabHeight: tab.height, tabBottom: tab.bottom, vh: innerHeight, miniBottom: mini.bottom, tabTop: tab.top, h1Top: h1.top };
      });
      assert.equal(Math.round(m.tabHeight), 56 + 34, 'the tab bar grows by the home-indicator inset');
      assert.ok(m.miniBottom <= m.tabTop, 'the mini player sits above the tab bar, not behind it');
      assert.ok(m.h1Top >= 47, `the heading starts below the notch (top ${m.h1Top})`);
    } finally {
      await done();
    }
  });

  it('puts the tab bar and mini player out of the way while a text field has the keyboard', async () => {
    const { page, done } = await fresh();
    try {
      await seed(page, data);
      await visit(page, '/search');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('nav.tabbar')).display !== 'none'), true);
      await page.focus('input[type=search]');
      await sleep(300);
      assert.equal(await page.evaluate(() => document.getElementById('app').dataset.keyboard), 'open');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('nav.tabbar')).display), 'none');
      await page.evaluate(() => document.activeElement.blur());
      await sleep(400);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('nav.tabbar')).display !== 'none'), true);
    } finally {
      await done();
    }
  });

  it('input fields are at least 16px, so iOS does not zoom the page when one is focused', async () => {
    const { page, done } = await fresh();
    try {
      for (const path of ['/search', '/library?modal=new-playlist', '/profile?modal=auth.register']) {
        await visit(page, path);
        await sleep(300);
        const small = await page.evaluate(() => [...document.querySelectorAll('input:not([type=range]):not([type=file])')].filter((i) => parseFloat(getComputedStyle(i).fontSize) < 16).map((i) => `${i.type}:${getComputedStyle(i).fontSize}`));
        assert.deepEqual(small, [], `inputs on ${path}`);
      }
    } finally {
      await done();
    }
  });

  it('honours "reduce motion": animations and transitions collapse to nothing', async () => {
    const { page, done } = await fresh();
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await visit(page, '/');
      const durations = await page.evaluate(() => {
        const el = document.createElement('div');
        el.className = 'skeleton';
        el.style.cssText = 'width:10px;height:10px';
        document.body.appendChild(el);
        const after = getComputedStyle(el, '::after');
        return { animation: parseFloat(after.animationDuration), transition: parseFloat(getComputedStyle(document.querySelector('button')).transitionDuration) };
      });
      assert.ok(durations.animation < 0.01, `animation ${durations.animation}s`);
      assert.ok(durations.transition < 0.01, `transition ${durations.transition}s`);
    } finally {
      await done();
    }
  });
});
