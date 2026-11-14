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
 * A Chrome to drive: the one named by CHROME_PATH, a system Chrome (CI runners have
 * one), or, in a bare sandbox, the Chromium bundled in @sparticuz/chromium.
 */
async function findChrome() {
  const system = SYSTEM.find((path) => existsSync(path));
  if (system) return { executablePath: system, args: [] };
  process.env.AWS_EXECUTION_ENV ||= 'AWS_Lambda_nodejs22.x'; // makes the bundled package unpack its libraries
  const { default: chromium } = await import('@sparticuz/chromium');
  return { executablePath: await chromium.executablePath(), args: chromium.args };
}

export async function launch(viewport = VIEWPORTS['390x844']) {
  const chrome = await findChrome();
  const browser = await puppeteer.launch({
    executablePath: chrome.executablePath,
    args: [...chrome.args, '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    headless: 'shell',
    defaultViewport: viewport,
  });
  return browser;
}

export async function newPage(browser, { theme = 'dark', viewport } = {}) {
  const page = await browser.newPage();
  if (viewport) await page.setViewport(viewport);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: 'no-preference' }]);
  const problems = [];
  page.on('console', (m) => { if (['error'].includes(m.type())) problems.push(`console.${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  page.on('requestfailed', (r) => { if (!/\/stream\/|net::ERR_ABORTED/.test(r.failure()?.errorText + r.url())) problems.push(`requestfailed: ${r.url().slice(0, 100)} ${r.failure()?.errorText}`); });
  return { page, problems };
}
