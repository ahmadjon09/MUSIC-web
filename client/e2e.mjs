import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://127.0.0.1:4321';
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });

const errors = [];
const reqs = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 180)); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 180)));
page.on('requestfailed', (r) => errors.push('reqfail: ' + r.url().slice(0, 90)));
page.on('response', (r) => {
  const u = r.url();
  if (u.includes('/stream/') || u.includes('/resolve/') || u.includes('/session')) reqs.push(`${r.status()} ${u.replace(BASE, '')}`);
});

const t0 = Date.now();
await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 90000 });
console.log(`home loaded in ${Date.now() - t0} ms`);

// click the first play button in the trending shelf
const playBtn = page.locator('button[aria-label^="Play "]').first();
await playBtn.click({ timeout: 20000 }).catch((e) => console.log('click failed:', e.message.slice(0, 120)));

await page.waitForTimeout(9000);

const state = await page.evaluate(() => {
  const a = document.querySelector('audio');
  return {
    hasAudio: Boolean(a),
    src: a?.currentSrc?.slice(0, 110) ?? null,
    paused: a?.paused ?? null,
    currentTime: a ? Number(a.currentTime.toFixed(2)) : null,
    duration: a ? (Number.isFinite(a.duration) ? Number(a.duration.toFixed(1)) : null) : null,
    buffered: a?.buffered?.length ? Number(a.buffered.end(a.buffered.length - 1).toFixed(1)) : 0,
    readyState: a?.readyState ?? null,
    error: a?.error ? { code: a.error.code, message: a.error.message } : null,
  };
});
console.log('audio state:', JSON.stringify(state));
console.log('network (session/resolve/stream):', reqs.slice(0, 12));

// seek into the track and confirm the buffered window moves
if (state.hasAudio && !state.paused) {
  const t = await page.evaluate(async () => {
    const a = document.querySelector('audio');
    a.currentTime = Math.max(30, a.currentTime + 30);
    await new Promise((r) => setTimeout(r, 3500));
    return { currentTime: Number(a.currentTime.toFixed(2)), buffered: Number(a.buffered.end(a.buffered.length - 1).toFixed(1)) };
  });
  console.log('after seek:', JSON.stringify(t));
  const mediaState = await page.evaluate(() => navigator.mediaSession?.playbackState ?? 'unavailable');
  console.log('media session:', mediaState);
}

await page.screenshot({ path: '/home/user/client/.shots/playing.png' });
await browser.close();
console.log('console errors:', errors.length ? errors.slice(0, 6) : 'none');
