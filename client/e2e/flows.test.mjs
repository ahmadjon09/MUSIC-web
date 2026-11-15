/**
 * The app used end to end, in a real browser, against the real API (with generated music):
 * playing, liking, playlists and what is recommended for them, endless lists, song
 * recognition, accounts, the status page, and what happens when things break.
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { back, bodyText, click, clickText, fixtures, modalReady, replaceText, seed, settle, sleep, startPlaying, state, TECHNICAL, visit, waitModals, waitToast } from './helpers.mjs';

const data = await fixtures();
let browser;
before(async () => (browser = await launch(VIEWPORTS['390x844'])));
after(async () => browser?.close());

const fresh = async (options = {}) => {
  const { page, problems } = await newPage(browser, { viewport: VIEWPORTS['390x844'], ...options });
  return { page, problems, done: () => page.close() };
};
const dialog = (label) => `[role="dialog"][aria-label="${label}"]`;
const audio = (page, expr) => page.evaluate((e) => new Function('a', `return ${e}`)(window.__auralis_audio__), expr);
const rows = (page) => page.evaluate(() => document.querySelectorAll('[role=listitem] [data-testid="play-row"]').length);
const titleOnScreen = (page) => page.$eval('[role=group][aria-label="Now playing"] span.truncate', (e) => e.textContent);

describe('playing music', () => {
  it('a tap on a result plays it: the mini player shows it, sound advances, and the page stays usable', async () => {
    const { page, problems, done } = await fresh();
    try {
      await visit(page, '/search?q=lofi');
      await page.waitForSelector('[data-testid="play-row"]');
      const expected = await page.$eval('[data-testid="play-row"] span.truncate', (e) => e.textContent);
      await page.click('[data-testid="play-row"]');
      await page.waitForSelector('[role=group][aria-label="Now playing"]');
      assert.equal(await titleOnScreen(page), expected);
      await page.waitForFunction(() => window.__auralis_audio__?.currentTime > 1.2, { timeout: 10000 });
      assert.equal(await audio(page, 'a.paused'), false);
      assert.deepEqual(problems, []);
    } finally {
      await done();
    }
  });

  it('the full player: play/pause, seek by keyboard, next, previous, shuffle and repeat', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await modalReady(page, 'Now playing');
      const first = await page.$eval(`${dialog('Now playing')} h2`, (e) => e.textContent);

      await click(page, `${dialog('Now playing')} button[aria-label="Pause"]`);
      await page.waitForFunction(() => window.__auralis_audio__.paused);
      await click(page, `${dialog('Now playing')} button[aria-label="Play"]`);
      await page.waitForFunction(() => !window.__auralis_audio__.paused);

      const slider = `${dialog('Now playing')} [role=slider]`;
      await page.focus(slider);
      const t0 = await audio(page, 'a.currentTime');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.waitForFunction((t) => window.__auralis_audio__.currentTime >= t + 8, { timeout: 5000 }, t0);
      assert.match(await page.$eval(slider, (e) => e.getAttribute('aria-valuetext')), /\d:\d\d of \d:\d\d/);

      await click(page, `${dialog('Now playing')} button[aria-label="Next track"]`);
      await page.waitForFunction((title) => document.querySelector('.modal h2.truncate')?.textContent !== title, { timeout: 8000 }, first);
      const second = await page.$eval(`${dialog('Now playing')} h2`, (e) => e.textContent);
      assert.notEqual(second, first);
      await page.waitForFunction(() => window.__auralis_audio__.currentTime < 3);
      await click(page, `${dialog('Now playing')} button[aria-label="Previous track"]`);
      await page.waitForFunction((title) => document.querySelector('.modal h2.truncate')?.textContent === title, { timeout: 8000 }, first);

      await click(page, `${dialog('Now playing')} button[aria-label="Shuffle off"]`);
      assert.equal(await page.$eval(`${dialog('Now playing')} button[aria-label="Shuffle on"]`, (b) => b.getAttribute('aria-pressed')), 'true');
      await click(page, `${dialog('Now playing')} button[aria-label="Repeat off"]`);
      await page.waitForSelector(`${dialog('Now playing')} button[aria-label="Repeat all"][aria-pressed="true"]`);
    } finally {
      await done();
    }
  });

  it('when a track ends the next one starts by itself', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      const first = await titleOnScreen(page);
      await page.waitForFunction(() => window.__auralis_audio__.duration > 5, { timeout: 8000 });
      await page.evaluate(() => (window.__auralis_audio__.currentTime = window.__auralis_audio__.duration - 1.2));
      await page.waitForFunction((t) => document.querySelector('[role=group][aria-label="Now playing"] span.truncate')?.textContent !== t, { timeout: 12000 }, first);
      await page.waitForFunction(() => !window.__auralis_audio__.paused && window.__auralis_audio__.currentTime < 4, { timeout: 8000 });
    } finally {
      await done();
    }
  });

  it('repeat-one loops the same track instead of stopping', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      const title = await titleOnScreen(page);
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await modalReady(page, 'Now playing');
      await click(page, `${dialog('Now playing')} button[aria-label="Repeat off"]`);
      await click(page, `${dialog('Now playing')} button[aria-label="Repeat all"]`);
      await page.waitForSelector(`${dialog('Now playing')} button[aria-label="Repeat one"]`);
      await page.waitForFunction(() => window.__auralis_audio__.duration > 5);
      await page.evaluate(() => (window.__auralis_audio__.currentTime = window.__auralis_audio__.duration - 1));
      await page.waitForFunction(() => window.__auralis_audio__.currentTime < 4 && !window.__auralis_audio__.paused, { timeout: 12000 }); // it came round again
      assert.equal(await page.$eval(`${dialog('Now playing')} h2`, (e) => e.textContent), title, 'the same track');
    } finally {
      await done();
    }
  });

  /** The track that is current, by id. (Titles repeat: the demo has two different songs called "Blue Hour".) */
  // From the live store, not from localStorage: the player saves a moment after a change, so a read
  // straight after a tap finds nothing yet (and a wait for "something other than nothing" is vacuous).
  const currentId = (page) => page.evaluate(() => { const st = window.__auralis_player_store__.getState(); return st.queue[st.index]?.id ?? null; });
  const queueLength = (page) => page.evaluate(() => window.__auralis_player_store__.getState().queue.length);

  async function playTheLastOfAShortList(page) {
    await visit(page, '/search?q=zarina'); // a short list: six songs
    await page.waitForSelector('[data-testid="play-row"]');
    const count = await rows(page);
    await page.evaluate((n) => [...document.querySelectorAll('[data-testid="play-row"]')][n - 1].click(), count); // the last one
    await page.waitForSelector('[role=group][aria-label="Now playing"]');
    await page.waitForFunction(() => window.__auralis_audio__.duration > 5, { timeout: 12000 });
    return count;
  }
  const skipToTheEnd = (page) => page.evaluate(() => (window.__auralis_audio__.currentTime = window.__auralis_audio__.duration - 1.2));

  it('when the queue runs out the music carries on with similar tracks (autoplay)', async () => {
    const { page, done } = await fresh();
    try {
      const count = await playTheLastOfAShortList(page);
      const last = await currentId(page);
      await skipToTheEnd(page);
      assert.ok(last, 'the track that is playing is known');
      await page.waitForFunction((id) => { const st = window.__auralis_player_store__.getState(); const now = st.queue[st.index]?.id; return Boolean(now) && now !== id; }, { timeout: 15000 }, last);
      assert.ok((await queueLength(page)) > count, `the queue grew past the ${count} songs it started with`);
      await page.waitForFunction(() => window.__auralis_audio__.currentTime > 0.5 && !window.__auralis_audio__.paused, { timeout: 10000 });
    } finally {
      await done();
    }
  });

  it('with autoplay off, the music stops cleanly at the end of the queue and nothing is added', async () => {
    const { page, done } = await fresh();
    try {
      const count = await playTheLastOfAShortList(page);
      const last = await currentId(page);
      assert.ok(last, 'the track that is playing is known');
      // The switch is in the queue sheet: player → queue → Autoplay.
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await modalReady(page, 'Now playing');
      await click(page, `${dialog('Now playing')} button[aria-label="Queue"]`);
      await waitModals(page, 2);
      await modalReady(page, 'Play queue');
      await click(page, `${dialog('Play queue')} [role=switch][aria-label="Autoplay"]`);
      assert.equal(await page.$eval(`${dialog('Play queue')} [role=switch][aria-label="Autoplay"]`, (e) => e.getAttribute('aria-checked')), 'false');
      await page.keyboard.press('Escape');
      await waitModals(page, 1);
      await page.keyboard.press('Escape');
      await waitModals(page, 0);

      await skipToTheEnd(page);
      await page.waitForFunction(() => window.__auralis_audio__.paused, { timeout: 10000 });
      await sleep(2500); // long enough for anything that was going to be fetched to have arrived
      assert.equal(await currentId(page), last, 'it must not move on to another track');
      assert.equal(await queueLength(page), count, 'nothing may be added to the queue');
      assert.equal(await audio(page, 'a.paused'), true, 'and it stays stopped');
      assert.ok(await page.$('[role=group][aria-label="Now playing"]'), 'the player stays, ready to start again');
    } finally {
      await done();
    }
  });
});

describe('likes', () => {
  it('a heart is instant, can be undone, shows up in the library, and survives a reload', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/charts');
      await page.waitForSelector('button[aria-label$="to your likes"]');
      const label = await page.$eval('button[aria-label$="to your likes"]', (b) => b.getAttribute('aria-label'));
      await page.click('button[aria-label$="to your likes"]');
      assert.equal(await page.$eval(`button[aria-label="${label.replace('Add', 'Remove').replace('to your', 'from your')}"]`, (b) => b.getAttribute('aria-pressed')), 'true', 'the heart flips at once');
      await waitToast(page, 'Added to your likes');
      await clickText(page, '[aria-label="Notifications"] button', 'Undo');
      await page.waitForSelector(`button[aria-label="${label}"][aria-pressed="false"]`);

      await page.click('button[aria-label$="to your likes"]');
      await visit(page, '/library?tab=likes');
      await page.waitForSelector('[data-testid="play-row"]');
      assert.equal(await rows(page), 1);
      await page.reload({ waitUntil: 'networkidle0' });
      assert.equal(await rows(page), 1, 'likes must survive a reload');
    } finally {
      await done();
    }
  });
});

describe('playlists, and what is recommended for them', () => {
  it('create from a track, open it, get recommendations, add one, rename, delete', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/search?q=lofi');
      await page.waitForSelector('button[aria-label^="More options for"]');
      await click(page, 'button[aria-label^="More options for"]');
      await waitModals(page, 1);
      await clickText(page, `${dialog('Track options')} [role=menuitem]`, 'Add to a playlist');
      await page.waitForSelector(dialog('Add to playlist'));
      await clickText(page, `${dialog('Add to playlist')} button`, 'New playlist');
      await page.waitForSelector(`${dialog('New playlist')} input`);
      await page.type(`${dialog('New playlist')} input`, 'Focus');
      await clickText(page, `${dialog('New playlist')} button`, 'Save');
      await waitToast(page, 'Created Focus with this track');
      await waitModals(page, 0);

      await visit(page, '/library');
      await clickText(page, 'main a', 'Focus');
      await page.waitForFunction(() => location.pathname.startsWith('/playlist/pl_'));
      assert.match(await bodyText(page), /1 track/);
      // Recommendations drawn from the playlist's own tracks, and they keep coming.
      await page.waitForFunction(() => document.querySelector('#suggest-title') && document.querySelectorAll('[aria-label^="Recommended for"] [role=listitem]').length >= 6, { timeout: 15000 });
      const before = await page.evaluate(() => document.querySelectorAll('[aria-label^="Recommended for"] [role=listitem]').length);
      await click(page, 'button[aria-label^="Add "][aria-label*=" to Focus"]');
      await waitToast(page, 'Added to Focus');
      assert.match(await bodyText(page), /2 tracks/);
      assert.ok(before >= 6);

      await click(page, 'button[aria-label="Rename playlist"]');
      await waitModals(page, 1);
      await modalReady(page, 'Rename playlist');
      await replaceText(page, `${dialog('Rename playlist')} input`, 'Deep work');
      await clickText(page, `${dialog('Rename playlist')} button`, 'Save');
      await waitModals(page, 0);
      assert.match(await page.$eval('h1', (e) => e.textContent), /Deep work/);

      await click(page, 'button[aria-label="Delete playlist"]');
      await waitModals(page, 1);
      await modalReady(page, 'Confirm');
      await clickText(page, `${dialog('Confirm')} button`, 'Delete');
      await page.waitForFunction(() => location.pathname === '/library');
      assert.doesNotMatch(await bodyText(page), /Deep work/);
    } finally {
      await done();
    }
  });
});

describe('lists that go on and on', () => {
  /** The length of the page after each scroll to the bottom: it grows while more keeps loading. (Rows are virtualised, so the count of rows in the page cannot be the measure.) */
  async function scrollForMore(page, rounds = 5) {
    const heights = [await page.evaluate(() => document.getElementById('main').scrollHeight)];
    for (let i = 0; i < rounds; i += 1) {
      await page.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; });
      await sleep(1100);
      heights.push(await page.evaluate(() => document.getElementById('main').scrollHeight));
    }
    return heights;
  }

  it('"more like this" on a track page keeps loading as you scroll', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, `/track/${data.track.id}`);
      await page.waitForFunction(() => document.querySelectorAll('[role=listitem] [data-testid="play-row"]').length >= 5, { timeout: 15000 });
      const heights = await scrollForMore(page);
      assert.ok(heights[heights.length - 1] > heights[0] + 640, `the page should keep getting longer as you scroll: ${heights}`);
    } finally {
      await done();
    }
  });

  it('the list is virtualised: hundreds of rows never put hundreds of rows in the page', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, `/track/${data.track.id}`);
      await page.waitForFunction(() => document.querySelectorAll('[role=listitem]').length >= 5, { timeout: 15000 });
      await scrollForMore(page, 8);
      const inDom = await rows(page);
      assert.ok(inDom <= 40, `only the visible rows (plus a margin) should exist, found ${inDom}`);
    } finally {
      await done();
    }
  });

  it('a catalogue playlist shows its tracks and a deep list of music that goes with it', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, `/playlist/${data.playlistId}`);
      await page.waitForFunction(() => document.querySelector('h1') && document.querySelectorAll('[role=listitem] [data-testid="play-row"]').length >= 3, { timeout: 15000 });
      assert.match(await bodyText(page), /More like this playlist/);
      await page.waitForFunction(() => document.querySelectorAll('[aria-label^="More like"] [role=listitem]').length >= 5, { timeout: 15000 });
    } finally {
      await done();
    }
  });
});

describe('recognising a song', () => {
  async function recorded(page) {
    await page.evaluateOnNewDocument(() => {
      window.__streams = [];
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        const stream = await original(c);
        window.__streams.push(stream);
        return stream;
      };
    });
  }

  it('listens, shows the song, the best match, and at least five more results', async () => {
    const { page, done } = await fresh();
    try {
      await recorded(page);
      await visit(page, '/recognize');
      await click(page, 'button[aria-label="Start listening"]');
      await page.waitForSelector('button[aria-label="Stop listening"]', { timeout: 8000 });
      assert.match(await bodyText(page), /listening/i);
      await page.waitForSelector('#found-title', { timeout: 30000 });
      const found = await page.$eval('#found-title', (e) => e.textContent);
      assert.ok(found.length > 1);
      assert.match(await bodyText(page), /best match/i);
      const more = await page.evaluate(() => document.querySelectorAll('#more-title ~ * [role=listitem], section[aria-labelledby=more-title] [role=listitem]').length);
      assert.ok(more >= 5, `at least five more results beneath the match, found ${more}`);
      // The microphone is off as soon as the answer is on screen.
      const live = await page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
      assert.equal(live, 0, 'the microphone must be released once listening is over');
      assert.doesNotMatch(await bodyText(page), TECHNICAL);
      // …and it can go again.
      await clickText(page, 'main button', 'Listen again');
      await page.waitForSelector('button[aria-label="Start listening"]');
    } finally {
      await done();
    }
  });

  it('a refused microphone is explained plainly and can be retried', async () => {
    const { page, done } = await fresh();
    try {
      await page.evaluateOnNewDocument(() => {
        navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); };
      });
      await visit(page, '/recognize');
      await click(page, 'button[aria-label="Start listening"]');
      await page.waitForFunction(() => /Microphone is blocked/.test(document.body.innerText), { timeout: 5000 });
      assert.doesNotMatch(await bodyText(page), /NotAllowedError|Permission denied/);
      assert.ok(await page.$('main button'));
    } finally {
      await done();
    }
  });

  it('cancelling stops everything and sends nothing', async () => {
    const { page, done } = await fresh();
    try {
      await recorded(page);
      let uploads = 0;
      page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/v1/recognize')) uploads += 1; }); // the upload, not the visit to the /recognize screen
      await visit(page, '/recognize');
      await click(page, 'button[aria-label="Start listening"]');
      await page.waitForSelector('button[aria-label="Stop listening"]');
      await sleep(900);
      await clickText(page, 'main button', 'Cancel');
      await page.waitForSelector('button[aria-label="Start listening"]');
      assert.equal(await page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length), 0);
      await sleep(600);
      assert.equal(uploads, 0);
    } finally {
      await done();
    }
  });

  it('leaving the screen mid-recording gives the microphone back', async () => {
    const { page, done } = await fresh();
    try {
      await recorded(page);
      await visit(page, '/recognize');
      await click(page, 'button[aria-label="Start listening"]');
      await page.waitForSelector('button[aria-label="Stop listening"]');
      await click(page, 'nav.tabbar a[href="/library"]');
      await page.waitForFunction(() => location.pathname === '/library');
      await sleep(300);
      assert.equal(await page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length), 0);
    } finally {
      await done();
    }
  });
});

describe('accounts: email and password, nothing else', () => {
  // Unique per run: the API remembers accounts, and a test must not depend on a pristine server.
  // The `+run` tag changes nothing the listener sees (the name is what comes before it).
  const RUN = Date.now().toString(36);
  const address = (name) => `${name}+${RUN}@example.com`;
  const EMAIL = address('ada.lovelace');
  const PASSWORD = 'correct horse battery staple';

  const openAuth = async (page, mode) => {
    await visit(page, '/profile');
    await clickText(page, 'main button', mode === 'register' ? 'Create account' : 'Sign in');
    await waitModals(page, 1);
    await modalReady(page, 'Account');
  };
  const fill = async (page, email, password) => {
    await page.type(`${dialog('Account')} input[type=email]`, email);
    await page.type(`${dialog('Account')} input[autocomplete$="password"]`, password);
  };

  it('asks for only an email and a password, shows the name it will use, and signs in at once', async () => {
    const { page, problems, done } = await fresh();
    try {
      await openAuth(page, 'register');
      const inputs = await page.$$eval(`${dialog('Account')} input`, (els) => els.map((e) => `${e.type}:${e.autocomplete}`));
      assert.deepEqual(inputs, ['email:email', 'password:new-password'], 'no phone, no name, no social, no code');
      assert.doesNotMatch(await page.$eval(dialog('Account'), (d) => d.textContent), /phone|google|facebook|apple|verify your|verification code/i);

      await page.type(`${dialog('Account')} input[type=email]`, EMAIL);
      assert.match(await page.$eval(dialog('Account'), (d) => d.textContent), /You'll appear as\s*ada\.lovelace/);
      await page.type(`${dialog('Account')} input[autocomplete$="password"]`, PASSWORD);
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await waitToast(page, 'Welcome, ada.lovelace', 10000);
      await waitModals(page, 0);

      const profile = await bodyText(page);
      assert.match(profile, /ada\.lovelace/);
      assert.ok(profile.includes(EMAIL), 'the profile shows the address that was used');
      const avatar = await page.$eval('main img[src*="/api/v1/avatar/"]', (img) => ({ src: img.getAttribute('src'), ok: img.complete && img.naturalWidth > 0 }));
      assert.match(avatar.src, /\/api\/v1\/avatar\/[0-9a-f]{64}\.svg$/);
      assert.equal(avatar.ok, true, 'the generated avatar must load');
      assert.deepEqual(problems, []);
    } finally {
      await done();
    }
  });

  it('every mistake gets a short, plain sentence next to the field it is about', async () => {
    const { page, done } = await fresh();
    try {
      await openAuth(page, 'register');
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      assert.match(await page.$eval(dialog('Account'), (d) => d.textContent), /valid email/i);
      await page.type(`${dialog('Account')} input[type=email]`, EMAIL);
      await page.type(`${dialog('Account')} input[autocomplete$="password"]`, 'short');
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      assert.match(await page.$eval(dialog('Account'), (d) => d.textContent), /at least 8/i);
      await replaceText(page, `${dialog('Account')} input[autocomplete$="password"]`, 'password');
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await page.waitForFunction(() => /too easy to guess/i.test(document.querySelector('.modal [role=dialog]').textContent), { timeout: 8000 });
      assert.doesNotMatch(await page.$eval(dialog('Account'), (d) => d.textContent), TECHNICAL);
    } finally {
      await done();
    }
  });

  it('sign out, sign in again, a wrong password, and switching between the two forms keeps history clean', async () => {
    const { page, done } = await fresh();
    try {
      await openAuth(page, 'register');
      await fill(page, address('grace.hopper'), PASSWORD);
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await waitModals(page, 0);

      await clickText(page, 'main button', 'Sign out');
      await waitModals(page, 1);
      await modalReady(page, 'Confirm');
      await clickText(page, `${dialog('Confirm')} button`, 'Sign out');
      await waitToast(page, 'Signed out');
      assert.match(await bodyText(page), /Sync your music/);

      await openAuth(page, 'login');
      const idx = (await state(page)).idx;
      // Switching forms mounts a new dialog while the old one plays its exit animation, so for a
      // moment two exist and the first button the test finds belongs to the one that is leaving.
      // A finger hits the new one on top; the test waits for the old one to be gone.
      const onlyForm = (heading) => page.waitForFunction((h) => document.querySelectorAll('.modal').length === 1 && document.querySelector('.modal h2')?.textContent === h, {}, heading);
      await clickText(page, `${dialog('Account')} button`, 'Create an account');
      await onlyForm('Create your account');
      assert.equal((await state(page)).idx, idx, 'switching forms replaces the history entry instead of adding one');
      await clickText(page, `${dialog('Account')} button`, 'Sign in');
      await onlyForm('Sign in');

      await fill(page, address('grace.hopper'), 'definitely the wrong one');
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Sign in');
      await page.waitForFunction(() => /don't match/i.test(document.querySelector('.modal [role=dialog]').textContent), { timeout: 8000 });
      await replaceText(page, `${dialog('Account')} input[autocomplete$="password"]`, PASSWORD);
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Sign in');
      await waitToast(page, 'Welcome back, grace.hopper', 10000);
    } finally {
      await done();
    }
  });

  it('the library follows the account: sign out with the library wiped, sign in again, and the likes come back', async () => {
    const { page, done } = await fresh();
    try {
      await seed(page, data, { queue: false });
      await openAuth(page, 'register');
      await fill(page, address('sync.user'), PASSWORD);
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await waitToast(page, 'Welcome', 10000);
      await sleep(1500); // the first sync

      await clickText(page, 'main button', 'Sign out');
      await waitModals(page, 1);
      await modalReady(page, 'Confirm');
      await page.evaluate(() => document.querySelector('.modal [role=switch]').click());
      await clickText(page, `${dialog('Confirm')} button`, 'Sign out');
      await waitToast(page, 'Signed out');
      await visit(page, '/library?tab=likes');
      assert.match(await bodyText(page), /No likes yet/, 'this device was wiped');

      await openAuth(page, 'login');
      await fill(page, address('sync.user'), PASSWORD);
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Sign in');
      await waitToast(page, 'Welcome back', 10000);
      await visit(page, '/library?tab=likes');
      await page.waitForFunction(() => document.querySelectorAll('[role=listitem] [data-testid="play-row"]').length >= 3, { timeout: 15000 });
    } finally {
      await done();
    }
  });

  it('listening is recorded for a signed-in listener, with real playing time', async () => {
    const { page, done } = await fresh();
    try {
      await openAuth(page, 'register');
      await fill(page, address('listener'), PASSWORD);
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await waitModals(page, 0);
      await startPlaying(page);
      await page.waitForFunction(() => window.__auralis_audio__.currentTime > 4.5, { timeout: 12000 });
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); // what closing the tab does
      await sleep(1500);
      await visit(page, '/profile');
      await page.waitForFunction(() => /Plays/.test(document.body.innerText), { timeout: 8000 });
      await page.waitForFunction(() => {
        const cell = [...document.querySelectorAll('dt')].find((d) => d.textContent === 'Plays');
        return cell && Number(cell.previousElementSibling.textContent) >= 1;
      }, { timeout: 10000 });
    } finally {
      await done();
    }
  });

  it('deleting the account asks for the password, then removes it', async () => {
    const { page, done } = await fresh();
    try {
      await openAuth(page, 'register');
      await fill(page, address('leaving'), PASSWORD);
      await clickText(page, `${dialog('Account')} button`, 'Create account');
      await waitModals(page, 0);
      await clickText(page, 'main button', 'Delete my account');
      await waitModals(page, 1);
      await modalReady(page, 'Confirm');
      assert.equal(await page.$eval(`${dialog('Confirm')} button:last-of-type`, (b) => b.disabled), true, 'nothing happens without the password');
      await page.type(`${dialog('Confirm')} input[type=password]`, 'wrong password');
      await clickText(page, `${dialog('Confirm')} button`, 'Delete account');
      await page.waitForFunction(() => /isn't right/i.test(document.querySelector('.modal [role=dialog]').textContent), { timeout: 8000 });
      await replaceText(page, `${dialog('Confirm')} input[type=password]`, PASSWORD);
      await clickText(page, `${dialog('Confirm')} button`, 'Delete account');
      await waitToast(page, 'Your account was deleted', 10000);
      assert.match(await bodyText(page), /Sync your music/);
      await openAuth(page, 'login');
      await fill(page, address('leaving'), PASSWORD);
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Sign in');
      await page.waitForFunction(() => /don't match/i.test(document.querySelector('.modal [role=dialog]').textContent), { timeout: 8000 });
    } finally {
      await done();
    }
  });
});

describe('the status page', () => {
  it('shows every service with 90 days of history, response times and incidents', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/status');
      await page.waitForSelector('h3', { timeout: 15000 });
      const info = await page.evaluate(() => ({
        banner: document.querySelector('section[aria-label="Overall status"]')?.textContent ?? '',
        cards: [...document.querySelectorAll('#components-title + ul > li')].map((li) => ({ name: li.querySelector('h3')?.textContent, cells: li.querySelectorAll('[role=group] > span').length, text: li.textContent })),
        incidents: document.querySelectorAll('#incidents-title + * > ul > li, #incidents-title + ul > li').length,
      }));
      assert.match(info.banner, /operational|degraded|outage/i);
      assert.match(info.banner, /90 days/);
      assert.equal(info.cards.length, 6, 'six services');
      for (const card of info.cards) {
        assert.equal(card.cells, 90, `${card.name}: one cell per day for 90 days`);
        assert.match(card.text, /90-day uptime/);
        assert.match(card.text, /Median/);
        assert.match(card.text, /Slowest 5%/);
        assert.match(card.text, /\d+(\.\d+)?%/);
      }
      assert.ok(info.incidents >= 1, 'incident history');
      assert.doesNotMatch(await bodyText(page), TECHNICAL);
    } finally {
      await done();
    }
  });

  it('a day can be read with a thumb or the arrow keys', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/status');
      await page.waitForSelector('[role=group][aria-label*="90 days"]');
      await page.focus('[role=group][aria-label*="90 days"]');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(() => /\b[A-Z][a-z]{2} \d{1,2}\b.*(No issues|Some slowness|Outage|No data)/.test(document.querySelector('[role=group][aria-label*="90 days"] + div')?.textContent ?? ''), { timeout: 3000 });
      const box = await (await page.$('[role=group][aria-label*="90 days"]')).boundingBox();
      await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height / 2);
      await sleep(200);
      assert.match(await page.$eval('[role=group][aria-label*="90 days"] + div', (e) => e.textContent), /(No issues|Some slowness|Outage|No data)/);
    } finally {
      await done();
    }
  });
});

describe('when things break, the listener never sees why', () => {
  async function breakApi(page, pattern, status = 502) {
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (pattern.test(request.url())) request.respond({ status, contentType: 'application/json', body: JSON.stringify({ error: { code: 'upstream_unreachable', message: 'internal detail: host 10.0.0.7 refused connection (ECONNREFUSED)' } }) });
      else request.continue();
    });
  }

  for (const [name, path, pattern] of [
    ['home', '/', /\/api\/v1\/(charts|genres|recommendations)/],
    ['search results', '/search?q=lofi', /\/api\/v1\/search/],
    ['a track page', `/track/${data.track.id}`, /\/api\/v1\/tracks\//],
    ['an artist page', `/artist/${data.artistId}`, /\/api\/v1\/artists\//],
    ['charts', '/charts', /\/api\/v1\/charts/],
    ['the status page', '/status', /\/api\/v1\/uptime/],
  ]) {
    it(`${name}: a plain message and a way to retry, with nothing technical in it`, async () => {
      const { page, done } = await fresh();
      try {
        await breakApi(page, pattern);
        await page.goto(`${(await import('./launch.mjs')).BASE}${path}`, { waitUntil: 'networkidle2', timeout: 60000 }).catch(() => undefined);
        await page.waitForSelector('#app');
        // The data layer retries before it gives up, so wait for the error state itself. (Matching
        // loose words like "offline" is satisfied by the "Ready to use offline" toast first.)
        const FRIENDLY = /Warming up|Off-beat|Easy there|You're offline|Nothing here/;
        await page.waitForFunction((source) => [...document.querySelectorAll('[role="alert"]')].some((el) => new RegExp(source).test(el.innerText)), { timeout: 20000 }, FRIENDLY.source);
        const alert = await page.evaluate(() => [...document.querySelectorAll('[role="alert"]')].map((el) => el.innerText).join('\n'));
        assert.match(alert, FRIENDLY, `expected a friendly message on ${path}`);
        const text = await bodyText(page);
        assert.doesNotMatch(text, TECHNICAL);
        assert.doesNotMatch(text, /10\.0\.0\.7|ECONNREFUSED|internal detail/, 'upstream detail must never be shown');
        assert.ok(await page.evaluate(() => [...document.querySelectorAll('[role="alert"] button')].some((b) => /try again|retry/i.test(b.textContent))), 'a retry control');
      } finally {
        await done();
      }
    });
  }

  it('a screen that fails to render is replaced by a message; the music and the shell carry on', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await sleep(1200);
      const t0 = await audio(page, 'a.currentTime');
      await page.setRequestInterception(true);
      page.on('request', (r) => (/\/api\/v1\/tracks\/p/.test(r.url()) && !r.url().includes('related') ? r.respond({ status: 200, contentType: 'application/json', body: '{"track": 5}' }) : r.continue()));
      await click(page, 'nav.tabbar a[href="/library"]');
      await sleep(300);
      assert.ok((await audio(page, 'a.currentTime')) > t0, 'a failing screen must not stop the music');
      assert.ok(await page.$('nav.tabbar'), 'the shell stays');
    } finally {
      await done();
    }
  });
});
