/** Protected operator UI, language picker and settings geometry. */
import assert from 'node:assert/strict';
import { before, after, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { clickText, visit, waitModals } from './helpers.mjs';

let browser;
before(async () => { browser = await launch(); });
after(async () => { await browser?.close(); });

it('rejects non-admin visitors without exposing account data', async () => {
  const { page, problems } = await newPage(browser);
  try {
    await visit(page, '/admin');
    assert.match(await page.$eval('main', (el) => el.textContent), /Administrator access required/);
    assert.equal(await page.$('input[aria-label="Search users"]'), null);
    assert.deepEqual(problems, []);
  } finally { await page.close(); }
});

it('the autoplay switch remains symmetric and the language picker is custom on phone and desktop', async () => {
  for (const viewport of ['390x844', '1440x900']) {
    const { page, problems } = await newPage(browser, { viewport: VIEWPORTS[viewport] });
    try {
      await visit(page, '/profile');
      assert.equal(await page.$('main select'), null);
      const switchButton = '[role=switch][aria-label="Autoplay"]';
      const geometry = await page.$eval(switchButton, (el) => {
        const button = el.getBoundingClientRect();
        const track = el.children[0].getBoundingClientRect();
        return { button: button.width, track: track.width, left: track.left - button.left, right: button.right - track.right, padding: getComputedStyle(el).paddingLeft };
      });
      assert.equal(geometry.button, 56);
      assert.equal(geometry.track, 48);
      assert.ok(Math.abs(geometry.left - geometry.right) < 1, JSON.stringify(geometry));
      assert.equal(geometry.padding, '0px');
      const before = await page.$eval(switchButton, (el) => el.getAttribute('aria-checked'));
      await page.click(switchButton);
      assert.notEqual(await page.$eval(switchButton, (el) => el.getAttribute('aria-checked')), before);
      await page.click('button[aria-label^="Choose language:"]');
      await page.waitForSelector('[role=dialog] [role=radio]');
      assert.equal(await page.$$eval('[role=dialog] [role=radio]', (els) => els.length), 3);
      await page.keyboard.press('Escape'); await waitModals(page, 0);
      assert.deepEqual(problems, []);
    } finally { await page.close(); }
  }
});

it('shows actual process charts and supports audited ban/unban', async () => {
  assert.ok(process.env.DEMO_ADMIN_EMAIL && process.env.DEMO_ADMIN_PASSWORD, 'Start the demo API with DEMO_ADMIN_EMAIL and DEMO_ADMIN_PASSWORD, or use e2e/run.mjs.');
  const { page, problems } = await newPage(browser, { viewport: VIEWPORTS['1440x900'] });
  try {
    await visit(page, '/profile');
    await page.evaluate(async (email, password) => {
      const session = await fetch('/api/v1/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
      const headers = { 'Content-Type': 'application/json', 'X-Session-Token': session.token };
      const auth = await fetch('/api/v1/auth/login', { method: 'POST', headers, body: JSON.stringify({ email, password }) }).then((r) => r.json());
      if (auth.user?.role !== 'admin') throw new Error('The demo operator is not configured');
      await fetch('/api/v1/auth/register', { method: 'POST', headers, body: JSON.stringify({ email: `moderation+${Date.now()}@example.com`, password: 'correct horse battery' }) });
      localStorage.setItem('auralis.account.v1', JSON.stringify(auth));
    }, process.env.DEMO_ADMIN_EMAIL, process.env.DEMO_ADMIN_PASSWORD);
    await visit(page, '/admin');
    await page.waitForSelector('.recharts-surface');
    assert.match(await page.$eval('main', (el) => el.textContent), /Actual measurements only/);
    await clickText(page, '[role=tab]', 'People');
    await page.waitForSelector('input[aria-label="Search users"]');
    await page.type('input[aria-label="Search users"]', 'moderation+');
    await clickText(page, 'main form[role=search] button', 'Search');
    await page.waitForFunction(() => [...document.querySelectorAll('main li')].some((el) => el.textContent.includes('moderation+')));
    await page.click('main li button[aria-label="Suspend account"]');
    await page.type('input[maxlength="300"]', 'Browser regression test');
    await page.click('main form input[type=checkbox]');
    await clickText(page, 'main form button', 'Confirm action');
    await page.waitForSelector('main li button[aria-label="Restore account"]', { timeout: 10000 });
    await page.click('main li button[aria-label="Restore account"]');
    await page.click('main form input[type=checkbox]');
    await clickText(page, 'main form button', 'Confirm action');
    await page.waitForSelector('main li button[aria-label="Suspend account"]', { timeout: 10000 });
    await clickText(page, '[role=tab]', 'Audit');
    await page.waitForSelector('[aria-labelledby="admin-audit"]');
    await page.waitForFunction(() => document.querySelector('[aria-labelledby="admin-audit"]')?.textContent.includes('Restore account'), { timeout: 10000 });
    assert.deepEqual(problems, []);
  } catch (error) {
    console.error(await page.$eval('main', (el) => el.innerText), problems);
    await page.screenshot({ path: '/tmp/auralis-admin.png', fullPage: true });
    throw error;
  } finally { await page.close(); }
});
