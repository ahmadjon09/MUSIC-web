/** Consent, language and independently routed player regressions. */
import assert from 'node:assert/strict';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { animationsDone, clickText, startPlaying, visit, waitModals } from './helpers.mjs';

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

describe('upgrade regressions', () => {
  it('requires guest consent once and remembers acceptance after reload', async () => {
    const { page, problems } = await newPage(browser, { acceptConsent: false });
    try {
      await visit(page, '/');
      await waitModals(page, 1);
      assert.match(await page.$eval('[role=dialog]', (el) => el.textContent), /Accept Terms/);
      await page.keyboard.press('Escape');
      assert.equal(await page.$$eval('.modal[data-state=open]', (els) => els.length), 1);
      await clickText(page, '[role=dialog] button', 'Accept Terms');
      await waitModals(page, 0);
      await page.reload({ waitUntil: 'networkidle0' });
      await waitModals(page, 0);
      assert.ok(await page.evaluate(() => JSON.parse(localStorage.getItem('auralis.guest-consent.v1')).at));
      assert.deepEqual(problems, []);
    } finally { await page.close(); }
  });

  for (const viewport of ['390x844', '1440x900']) it(`keeps artwork and orders independent player overlays at ${viewport}`, async () => {
    const { page, problems } = await newPage(browser, { viewport: VIEWPORTS[viewport] });
    try {
      await startPlaying(page);
      await page.click(viewport === '390x844' ? '[data-testid=open-player]' : 'button[aria-label="Open full-screen player"]');
      await waitModals(page, 1);
      assert.equal(new URL(page.url()).searchParams.get('player'), 'open');
      assert.equal(new URL(page.url()).searchParams.has('modal'), false);
      const player = '[role=dialog][aria-label="Now playing"]';
      await page.waitForFunction((s) => [...document.querySelectorAll(`${s} img`)].some((img) => img.naturalWidth > 0 && getComputedStyle(img).opacity === '1'), {}, player);
      await page.click(`${player} button[aria-label="Queue"]`);
      await waitModals(page, 2);
      const layers = await page.$$eval('.modal[data-state=open]', (els) => els.map((el) => ({ name: el.querySelector('[role=dialog]').ariaLabel, z: Number(getComputedStyle(el).zIndex) })));
      assert.ok(layers.find((el) => el.name === 'Play queue').z > layers.find((el) => el.name === 'Now playing').z);
      await page.keyboard.press('Escape'); await waitModals(page, 1);
      await page.click(`${player} button[aria-label="Lyrics"]`); await waitModals(page, 2);
      assert.equal(new URL(page.url()).searchParams.getAll('modal').length, 1);
      await page.keyboard.press('Escape'); await waitModals(page, 1);
      await page.keyboard.press('Escape'); await waitModals(page, 0);
      assert.deepEqual(problems, []);
    } finally { await page.close(); }
  });

  it('switches all three locales and requires registration consent', async () => {
    const { page, problems } = await newPage(browser, { viewport: VIEWPORTS['1440x900'] });
    try {
      await visit(page, '/profile');
      for (const [language, heading] of [['uz', 'Profil'], ['ru', 'Профиль'], ['en', 'Profile']]) {
        await page.click('button[aria-haspopup=dialog]');
        await page.waitForSelector('[role=dialog] [role=radio]');
        await page.evaluate((lang) => [...document.querySelectorAll('[role=dialog] [role=radio]')].find((el) => el.querySelector('[lang]')?.lang === lang).click(), language);
        await waitModals(page, 0);
        await page.waitForFunction((lang, title) => document.documentElement.lang === lang && document.querySelector('h1')?.textContent === title, {}, language, heading);
      }
      await clickText(page, 'main button', 'Create account');
      await waitModals(page, 1);
      await animationsDone(page);
      await page.waitForSelector('input[autocomplete=name]');
      await page.type('input[autocomplete=name]', 'Upgrade Listener');
      await page.type('input[type=email]', `upgrade+${Date.now()}@example.com`);
      await page.type('input[autocomplete=new-password]', 'correct horse battery');
      await page.click('[role=dialog] button[type=submit]');
      await page.waitForSelector('[role=dialog] input[type=checkbox]');
      assert.equal(await page.$eval('[role=dialog] button[type=submit]', (el) => el.disabled), true);
      await page.click('[role=dialog] input[type=checkbox]');
      await page.click('[role=dialog] button[type=submit]');
      await waitModals(page, 0, 10000);
      assert.match(await page.$eval('main', (el) => el.textContent), /Upgrade Listener/);
      assert.deepEqual(problems, []);
    } finally { await page.close(); }
  });
});

it('receives remote playlist edits and uploads local edits without a reload', async () => {
  const { page } = await newPage(browser);
  try {
    await visit(page, '/profile');
    await page.evaluate(async () => {
      const session = await fetch('/api/v1/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
      const auth = await fetch('/api/v1/auth/register-v2', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Token': session.token }, body: JSON.stringify({ email: `poll+${Date.now()}@example.com`, password: 'correct horse battery', display_name: 'Sync Listener', terms_accepted: true }) }).then((r) => r.json());
      localStorage.setItem('auralis.account.v1', JSON.stringify(auth));
      window.syncTestSession = session.token;
    });
    const session = await page.evaluate(() => window.syncTestSession);
    await visit(page, '/library');
    await page.evaluate(async (sessionToken) => {
      const { token } = JSON.parse(localStorage.getItem('auralis.account.v1'));
      const response = await fetch('/api/v1/me/state', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Session-Token': sessionToken, 'X-Auth-Token': token }, body: JSON.stringify({ changes: { 'playlist:pl_remote': { revision: 0, value: { id: 'pl_remote', name: 'From another device', trackIds: [], createdAt: Date.now(), updatedAt: Date.now() } } } }) });
      if (!response.ok) throw new Error('Remote state update failed');
    }, session);
    await page.waitForFunction(() => document.querySelector('main')?.textContent.includes('From another device'), { timeout: 8000 });
    await page.click('button[aria-label="New playlist"]'); await waitModals(page, 1);
    await page.waitForSelector('[role=dialog] input');
    await page.type('[role=dialog] input', 'From this device');
    await clickText(page, '[role=dialog] button', 'Save'); await waitModals(page, 0);
    await page.waitForFunction(async (sessionToken) => {
      const { token } = JSON.parse(localStorage.getItem('auralis.account.v1'));
      const data = await fetch('/api/v1/me/state', { headers: { 'X-Session-Token': sessionToken, 'X-Auth-Token': token } }).then((r) => r.json());
      return Object.values(data).some((entry) => entry.value?.name === 'From this device');
    }, { timeout: 8000 }, session);
  } finally { await page.close(); }
});
