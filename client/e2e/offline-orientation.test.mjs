import assert from 'node:assert/strict';
import { after, before, describe, it } from './test.mjs';
import { BASE, launch, newPage, VIEWPORTS } from './launch.mjs';

let browser;
before(async () => { browser = await launch(VIEWPORTS['390x844']); });
after(async () => { await browser?.close(); });

describe('offline, portrait and install', () => {
  it('loads offline after a visit, keeps the library accessible and returns online', async () => {
    const { page } = await newPage(browser, { viewport: VIEWPORTS['390x844'] });
    try {
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.setOfflineMode(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#offline-title');
      assert.match(await page.$eval('#offline-title', e => e.textContent), /offline/i);
      await page.click('section[aria-labelledby="offline-title"] a[href="/library"]');
      await page.waitForFunction(() => location.pathname === '/library' && !!document.querySelector('h1'));
      await page.setOfflineMode(false);
      await page.goto(BASE, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !document.querySelector('#offline-title'));
    } finally { await page.setOfflineMode(false); await page.close(); }
  });

  it('requests portrait for installed apps and prompts on a phone in landscape', async () => {
    const { page } = await newPage(browser, { viewport: VIEWPORTS['390x844'] });
    try {
      const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
      assert.equal(manifest.orientation, 'portrait');
      await page.goto(`${BASE}/profile`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.body.innerText.includes('Install the app'));
      await page.setViewport({ ...VIEWPORTS['390x844'], width: 844, height: 390 });
      await page.waitForSelector('#portrait-title');
      assert.equal(await page.$eval('#app', e => e.hasAttribute('inert')), true);
      await page.setViewport(VIEWPORTS['390x844']);
      await page.waitForFunction(() => !document.querySelector('#portrait-title'));
      assert.equal(await page.$eval('#app', e => e.hasAttribute('inert')), false);
      await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Install the app')).click());
      await page.waitForFunction(() => document.body.innerText.includes('Install Auralis'));
    } finally { await page.close(); }
  });
});
