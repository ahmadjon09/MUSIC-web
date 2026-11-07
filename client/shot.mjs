import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message.slice(0, 160)));
const t0 = Date.now();
const res = await page.goto('http://127.0.0.1:4321/', { waitUntil: 'networkidle', timeout: 60000 });
console.log('status', res.status(), 'load ms', Date.now() - t0);
const cs = await page.evaluate(() => {
  const el = document.querySelector('main') || document.body;
  const s = getComputedStyle(el);
  const card = document.querySelector('[class*="rounded-"]');
  return {
    bodyBg: getComputedStyle(document.body).backgroundColor,
    mainColor: s.color,
    bodyFont: s.fontFamily.slice(0, 60),
    cardBg: card ? getComputedStyle(card).backgroundColor : null,
    cssRules: [...document.styleSheets].reduce((n, sh) => { try { return n + sh.cssRules.length } catch { return n } }, 0),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim(),
  };
});
console.log(JSON.stringify(cs, null, 1));
await page.screenshot({ path: '/home/user/client/.shots/home.png', fullPage: false });
await browser.close();
console.log('console errors:', errors.length ? errors : 'none');
