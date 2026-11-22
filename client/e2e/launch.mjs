// Shared by every browser script: one real headless Chromium with phone emulation.
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

export const BASE = process.env.BASE || 'http://127.0.0.1:4173';
export const VIEWPORTS = {
  '360x740': { width: 360, height: 740, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '390x844': { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '412x915': { width: 412, height: 915, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '768x1024': { width: 768, height: 1024, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  '1024x768': { width: 1024, height: 768, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  '1440x900': { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};

const SYSTEM = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);

/**
 * A Chrome to drive: the one named by CHROME_PATH, a system Chrome (CI runners have one), or,
 * in a bare sandbox, the Chromium bundled in @sparticuz/chromium.
 *
 * The two are launched differently. A full Chrome has its own headless mode (`headless: true`).
 * The bundled build *is* a headless shell, and asking a full Chrome for `'shell'` fails outright
 * (Chrome 132 and later no longer contain the old headless mode), so the mode follows the binary.
 */
async function findChrome() {
  const system = SYSTEM.find((path) => existsSync(path));
  if (system) return { executablePath: system, args: [], headless: true };
  process.env.AWS_EXECUTION_ENV ||= 'AWS_Lambda_nodejs22.x'; // makes the bundled package unpack its libraries
  const { default: chromium } = await import('@sparticuz/chromium');
  return { executablePath: await chromium.executablePath(), args: chromium.args, headless: 'shell' };
}

export async function launch(viewport = VIEWPORTS['390x844']) {
  const chrome = await findChrome();
  const browser = await puppeteer.launch({
    executablePath: chrome.executablePath,
    args: [...chrome.args, '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    headless: chrome.headless,
    defaultViewport: viewport,
  });
  return browser;
}

/**
 * A fresh page on a wiped origin: storage, caches, tokens and service workers left by an
 * earlier test are cleared first, so every test starts as a first-time visitor. (A separate
 * browser context would do the same, but the bundled Chromium runs single-process, which
 * cannot make one.)
 */
export async function newPage(browser, { theme = 'dark', viewport, acceptConsent = true } = {}) {
  const page = await browser.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send('Storage.clearDataForOrigin', { origin: new URL(BASE).origin, storageTypes: 'all' }).catch(() => undefined);
  await cdp.detach().catch(() => undefined);
  if (acceptConsent) await page.evaluateOnNewDocument(() => localStorage.setItem('auralis.guest-consent.v1', JSON.stringify({ version: '2026-11', at: Date.now() })));
  if (viewport) await page.setViewport(viewport);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'no-preference' }]);
  const problems = [];
  page.on('console', (m) => { if (['error'].includes(m.type())) problems.push(`console.${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  page.on('requestfailed', (r) => { if (!/\/stream\/|net::ERR_ABORTED/.test(r.failure()?.errorText + r.url())) problems.push(`requestfailed: ${r.url().slice(0, 100)} ${r.failure()?.errorText}`); });
  return { page, problems };
}
