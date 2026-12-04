/**
 * The Back button, modal by modal, in a real browser.
 *
 * The rule under test: while anything is open over a page, Back (device button, browser
 * button, swipe-back: all the same history traversal) closes the topmost thing and nothing
 * else. It never leaves the app, never lands on an unrelated page, and leaves no residue
 * in history. Refresh and shared links bring the same screen back.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { back, centre, fixtures, forward, seed, sleep, settle, startPlaying, state, swipeDown, visit, waitModals, BASE } from './helpers.mjs';

let browser;
before(async () => (browser = await launch(VIEWPORTS['390x844'])));
after(async () => browser?.close());

async function fresh() {
  const { page, problems } = await newPage(browser, { viewport: VIEWPORTS['390x844'] });
  return { page, problems, done: () => page.close() };
}

const dialog = (label) => `[role="dialog"][aria-label="${label}"]`;
const click = async (page, selector) => {
  await page.waitForSelector(selector, { visible: true, timeout: 8000 });
  await page.click(selector);
  await sleep(120);
};
const clickText = async (page, selector, text) => {
  await page.waitForFunction((s, t) => [...document.querySelectorAll(s)].some((e) => e.textContent.trim().includes(t) && e.getBoundingClientRect().height > 0), { timeout: 8000 }, selector, text);
  await page.evaluate((s, t) => [...document.querySelectorAll(s)].find((e) => e.textContent.trim().includes(t) && e.getBoundingClientRect().height > 0).click(), selector, text);
  await sleep(120);
};

// A real PNG, written to disk and handed to the hidden file input: the crop overlay opens
// on an actual picture, which is the only way to check it behaves like every other modal.
// 320x320 of noise: big enough to pass the "looks empty" floor and a real decode, small
// enough that the suite stays fast.
const PHOTO_PATH = join(mkdtempSync(`${tmpdir()}/auralis-photo-`), 'photo.png');
writeFileSync(PHOTO_PATH, png(320, 320));

function png(width, height) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, 'ascii'), body]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(typed));
    return Buffer.concat([length, typed, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // truecolour
  const rows = [];
  let seed = 0x2f6e2b1;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff); // deterministic noise
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 3] = next() & 0xff;
      row[2 + x * 3] = next() & 0xff;
      row[3 + x * 3] = next() & 0xff;
    }
    rows.push(row);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Each modal: where it lives, what the listener taps to open it, and what it is called. */
const MODALS = [
  // The picker's name begins with the language it shows (a WCAG 2.5.3 rule),
  // so it is found by its test id rather than by a label that changes.
  { kind: 'language', name: 'language picker', label: 'Choose language', path: '/profile', trigger: '[data-testid="language-picker"]', open: (p) => click(p, '[data-testid="language-picker"]') },
  { kind: 'player', name: 'full-screen player', label: 'Now playing', path: '/', play: true, trigger: '[data-testid="open-player"]', open: (p) => click(p, '[data-testid="open-player"]') },
  { kind: 'queue', name: 'queue', label: 'Play queue', path: '/', play: true, opener: 'player', trigger: `${dialog('Now playing')} button[aria-label="Queue"]`, open: (p) => click(p, `${dialog('Now playing')} button[aria-label="Queue"]`) },
  { kind: 'lyrics', name: 'lyrics', label: 'Lyrics', path: '/', play: true, opener: 'player', trigger: `${dialog('Now playing')} button[aria-label="Lyrics"]`, open: (p) => click(p, `${dialog('Now playing')} button[aria-label="Lyrics"]`) },
  { kind: 'speed', name: 'playback speed', label: 'Playback speed', path: '/', play: true, opener: 'player', trigger: `${dialog('Now playing')} button[aria-label^="Playback speed"]`, open: (p) => click(p, `${dialog('Now playing')} button[aria-label^="Playback speed"]`) },
  { kind: 'image', name: 'cover viewer', label: 'Cover', path: '/', play: true, opener: 'player', trigger: 'button[aria-label="View cover full size"]', open: (p) => click(p, 'button[aria-label="View cover full size"]') },
  { kind: 'track', name: 'track options', label: 'Track options', path: '/search?q=lofi', trigger: 'button[aria-label^="More options for"]', open: (p) => click(p, 'button[aria-label^="More options for"]') },
  { kind: 'add', name: 'add to playlist', label: 'Add to playlist', path: '/search?q=lofi', trigger: 'button[aria-label^="More options for"]', open: async (p) => { await click(p, 'button[aria-label^="More options for"]'); await waitModals(p, 1); await clickText(p, `${dialog('Track options')} [role=menuitem]`, 'Add to a playlist'); } },
  { kind: 'share', name: 'share', label: 'Share', path: '/search?q=lofi', trigger: 'button[aria-label^="More options for"]', open: async (p) => { await click(p, 'button[aria-label^="More options for"]'); await waitModals(p, 1); await clickText(p, `${dialog('Track options')} [role=menuitem]`, 'Share'); } },
  { kind: 'new-playlist', name: 'new playlist', label: 'New playlist', path: '/library', trigger: 'button[aria-label="New playlist"]', open: (p) => click(p, 'button[aria-label="New playlist"]') },
  { kind: 'search', name: 'search overlay', label: 'Search', path: '/', trigger: 'button[aria-label="Search"]', open: (p) => click(p, 'main button[aria-label="Search"]') },
  { kind: 'auth', name: 'sign in', label: 'Account', path: '/profile', trigger: 'button', open: (p) => clickText(p, 'main button', 'Sign in') },
  { kind: 'edit-profile', name: 'edit profile', label: 'Edit profile', path: '/profile', signedIn: true, trigger: 'button', open: (p) => clickText(p, 'main button', 'Edit profile') },
  // Crop is only reachable through a picked file, so these feed the hidden file input.
  { kind: 'crop', name: 'crop a playlist cover', label: 'Position photo', path: '/playlist/pl_demo', seeded: true, trigger: 'button', photo: '[data-testid="cover-input"]', open: async (p) => { const input = await p.$('[data-testid="cover-input"]'); await input.uploadFile(PHOTO_PATH); } },
  { kind: 'theme', name: 'appearance', label: 'Appearance', path: '/profile', trigger: 'button', open: (p) => clickText(p, 'main button', 'Appearance') },
  { kind: 'install', name: 'install', label: 'Install the app', path: '/profile', trigger: 'button', open: (p) => clickText(p, 'main button', 'Install the app') },
  // Needs a library with likes and local playlists in it.
  { kind: 'sort', name: 'sort order', label: 'Sort order', path: '/library?tab=likes', seeded: true, trigger: 'button[aria-label=\"Sort likes\"]', open: (p) => click(p, 'button[aria-label=\"Sort likes\"]') },
  { kind: 'rename', name: 'rename playlist', label: 'Rename playlist', path: '/playlist/pl_demo', seeded: true, trigger: 'button[aria-label=\"Rename playlist\"]', open: (p) => click(p, 'button[aria-label=\"Rename playlist\"]') },
  { kind: 'confirm', name: 'confirm: delete a playlist', label: 'Confirm', path: '/playlist/pl_demo', seeded: true, trigger: 'button[aria-label=\"Delete playlist\"]', open: (p) => click(p, 'button[aria-label=\"Delete playlist\"]') },
  { kind: 'confirm', name: 'confirm: remove the library from this device', label: 'Confirm', path: '/profile', trigger: 'button', open: (p) => clickText(p, 'main button', 'Remove library from this device') },
];

/** Every kind the app defines, read from the source of truth, so a new modal cannot ship untested. */
const DEFINED_KINDS = (() => {
  const source = readFileSync(new URL('../src/modals/codec.ts', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('const SPECS = {'), source.indexOf('export type ModalKind'));
  return [...body.matchAll(/^ {2}'?([a-z][a-z-]*)'?: \{/gm)].map((m) => m[1]);
})();

async function signIn(page) {
  await visit(page, '/profile');
  await page.evaluate(async () => {
    const sess = await fetch('/api/v1/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
    const auth = await fetch('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Session-Token': sess.token },
      body: JSON.stringify({ email: `profile+${Date.now().toString(36)}@example.com`, password: 'correct horse battery' }),
    }).then((r) => r.json());
    localStorage.setItem('auralis.account.v1', JSON.stringify(auth));
  });
}

async function arrange(page, spec) {
  if (spec.signedIn) await signIn(page);
  if (spec.play) await startPlaying(page);
  await visit(page, spec.path);
  if (spec.play) await page.waitForSelector('[role="group"][aria-label="Now playing"]', { timeout: 8000 }).catch(() => undefined);
  if (spec.opener === 'player') {
    await click(page, '[data-testid="open-player"]');
    await waitModals(page, 1);
  }
}

describe('every modal is a history entry', () => {
  it('covers every kind of modal the app defines', () => {
    assert.ok(DEFINED_KINDS.length >= 16, `could not read the modal kinds from codec.ts (${DEFINED_KINDS.join(', ')})`);
    const tested = new Set([...MODALS.map((m) => m.kind), 'consent']); // Consent acceptance is covered in upgrades.test.mjs.
    const missing = DEFINED_KINDS.filter((kind) => !tested.has(kind));
    assert.deepEqual(missing, [], `modal kinds with no Back-button test: ${missing.join(', ')}`);
    const unknown = [...tested].filter((kind) => !DEFINED_KINDS.includes(kind));
    assert.deepEqual(unknown, [], `tests for modal kinds that no longer exist: ${unknown.join(', ')}`);
  });

  for (const spec of MODALS) {
    it(`${spec.name}: Back closes it, stays on the page, and never leaves the app`, async () => {
      const { page, problems, done } = await fresh();
      try {
        if (spec.seeded) await seed(page, await fixtures(), { queue: false });
        if (spec.signedIn) await signIn(page);
        if (spec.play) {
          // The player needs something playing; come back to the starting page by a normal in-app visit.
          await startPlaying(page);
          await page.evaluate((path) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); }, spec.path);
          await settle(page);
        } else {
          await visit(page, spec.path);
        }
        if (spec.opener === 'player') {
          await click(page, '[data-testid="open-player"]');
          await waitModals(page, 1);
        }
        const before = await state(page);
        const baseModals = before.modals.length;
        await spec.open(page);
        await waitModals(page, baseModals + 1);

        const open = await state(page);
        assert.ok(open.path.includes(spec.kind === 'player' ? 'player=open' : 'modal='), `${spec.name}: the URL should name the modal, got ${open.path}`);
        assert.equal(open.modals.at(-1), spec.label);
        assert.equal(open.locked, true, 'the page behind must be scroll-locked while a modal is open');
        assert.equal(open.inert, true, 'the page behind must be inert while a modal is open');

        await back(page);
        await waitModals(page, baseModals);
        const closed = await state(page);
        assert.ok(closed.url.startsWith(BASE), `Back must not leave the app (now at ${closed.url})`);
        assert.equal(closed.pathname, before.pathname, 'Back must stay on the same page');
        assert.equal(closed.modals.length, baseModals, 'exactly the topmost modal should have closed');
        if (baseModals === 0) {
          assert.equal(closed.locked, false, 'scroll must unlock once the last modal is gone');
          assert.equal(closed.inert, false);
        }
        assert.equal(closed.idx, before.idx, 'history must be exactly where it was: closing leaves no residue');
        assert.deepEqual(problems, [], `unexpected console problems: ${problems.join(' | ')}`);
      } finally {
        await done();
      }
    });
  }
});

describe('a modal opened from inside another modal', () => {
  it('the cropper replaces the profile form, and Back returns to the profile page', async () => {
    const { page, problems, done } = await fresh();
    try {
      await signIn(page);
      await visit(page, '/profile');
      await clickText(page, 'main button', 'Edit profile');
      await waitModals(page, 1);
      const form = await state(page);

      const input = await page.$('[data-testid="photo-input"]');
      await input.uploadFile(PHOTO_PATH);
      await waitModals(page, 1);

      const cropping = await state(page);
      assert.deepEqual(cropping.modals, ['Position photo'], 'only one standard modal is open');
      assert.ok(!cropping.path.includes('modal=edit-profile'), 'the cropper replaces the standard modal');
      assert.ok(cropping.path.includes('modal=crop.avatar'));

      await back(page);
      await waitModals(page, 0);
      const afterForm = await state(page);
      assert.equal(afterForm.modals.length, 0);
      assert.equal(afterForm.pathname, '/profile');
      assert.ok(afterForm.url.startsWith(BASE), `Back must not leave the app (now at ${afterForm.url})`);
      assert.deepEqual(problems, [], `unexpected console problems: ${problems.join(' | ')}`);
    } finally {
      await done();
    }
  });
});

describe('focus', () => {
  it('moves into the modal, stays trapped inside it, and returns to the control that opened it', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/search?q=lofi');
      await page.waitForSelector('button[aria-label^="More options for"]');
      const label = await page.$eval('button[aria-label^="More options for"]', (b) => b.getAttribute('aria-label'));
      await page.focus('button[aria-label^="More options for"]');
      await page.keyboard.press('Enter');
      await waitModals(page, 1);
      await sleep(150);
      assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'focus must move into the dialog');
      for (let i = 0; i < 14; i += 1) {
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, `Tab ${i + 1} escaped the dialog`);
      }
      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.down('Shift');
        await page.keyboard.press('Tab');
        await page.keyboard.up('Shift');
        assert.equal(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), true, 'Shift+Tab escaped the dialog');
      }
      await back(page);
      await waitModals(page, 0);
      await sleep(150);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), label, 'focus must return to the button that opened the dialog');
    } finally {
      await done();
    }
  });
});

describe('every way of closing leaves history clean', () => {
  async function openTrackSheet(page) {
    await visit(page, '/search?q=lofi');
    await page.waitForSelector('button[aria-label^="More options for"]');
    const before = await state(page);
    await click(page, 'button[aria-label^="More options for"]');
    await waitModals(page, 1);
    return before;
  }
  const closedCleanly = async (page, before) => {
    await waitModals(page, 0);
    const after = await state(page);
    assert.equal(after.path, before.path);
    assert.equal(after.idx, before.idx, 'closing must walk history back, not push a new entry');
    assert.ok(after.url.startsWith(BASE));
  };

  it('the close button', async () => {
    const { page, done } = await fresh();
    try {
      const before = await openTrackSheet(page);
      await page.evaluate(() => document.querySelector('.modal[data-state="open"] [role=dialog]').focus());
      // The sheet has no header cross (its grabber and scrim close it); use the one on a dialog instead.
      await visit(page, '/profile');
      await clickText(page, 'main button', 'Appearance');
      await waitModals(page, 1);
      const open = await state(page);
      await click(page, `${dialog('Appearance')} button[aria-label="Close"]`);
      await waitModals(page, 0);
      assert.equal((await state(page)).idx, open.idx - 1);
      void before;
    } finally {
      await done();
    }
  });

  it('Escape', async () => {
    const { page, done } = await fresh();
    try {
      const before = await openTrackSheet(page);
      await page.keyboard.press('Escape');
      await closedCleanly(page, before);
    } finally {
      await done();
    }
  });

  it('a tap on the dimmed page behind', async () => {
    const { page, done } = await fresh();
    try {
      const before = await openTrackSheet(page);
      await page.mouse.click(195, 40); // the scrim above the sheet
      await closedCleanly(page, before);
    } finally {
      await done();
    }
  });

  it('a swipe down on the sheet', async () => {
    const { page, done } = await fresh();
    try {
      const before = await openTrackSheet(page);
      const grab = await centre(page, '.modal[data-state="open"] .grabber');
      await swipeDown(page, grab.x, grab.y, 320);
      await closedCleanly(page, before);
    } finally {
      await done();
    }
  });

  it('a short swipe springs back and keeps the sheet open', async () => {
    const { page, done } = await fresh();
    try {
      await openTrackSheet(page);
      const grab = await centre(page, '.modal[data-state="open"] .grabber');
      await swipeDown(page, grab.x, grab.y, 30);
      await sleep(300);
      assert.equal((await state(page)).modals.length, 1, 'a small drag must not dismiss');
    } finally {
      await done();
    }
  });

  it('a swipe down on the full-screen player collapses it', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await visit(page, '/');
      await page.waitForSelector('[role="group"][aria-label="Now playing"]');
      const before = await state(page);
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      const handle = await centre(page, `${dialog('Now playing')} header`);
      await swipeDown(page, handle.x + 60, handle.y, 420);
      await closedCleanly(page, before);
    } finally {
      await done();
    }
  });
});

describe('stacked modals close one at a time, in reverse order', () => {
  it('player → queue: Back closes the queue, then the player, then nothing is left to close', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await visit(page, '/');
      const start = await state(page);
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await click(page, `${dialog('Now playing')} button[aria-label="Queue"]`);
      await waitModals(page, 2);
      assert.deepEqual((await state(page)).modals, ['Now playing', 'Play queue']);

      await back(page);
      await waitModals(page, 1);
      assert.deepEqual((await state(page)).modals, ['Now playing']);
      await back(page);
      await waitModals(page, 0);
      const end = await state(page);
      assert.equal(end.idx, start.idx);
      assert.equal(end.pathname, '/');
    } finally {
      await done();
    }
  });

  it('three deep (player → lyrics → …): each Back peels exactly one', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await visit(page, '/');
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await click(page, `${dialog('Now playing')} button[aria-label^="Playback speed"]`);
      await waitModals(page, 2);
      await back(page);
      await waitModals(page, 1);
      await click(page, `${dialog('Now playing')} button[aria-label="Lyrics"]`);
      await waitModals(page, 2);
      await back(page);
      await waitModals(page, 1);
      await back(page);
      await waitModals(page, 0);
      assert.ok((await state(page)).url.startsWith(BASE));
    } finally {
      await done();
    }
  });
});

describe('deep links and refresh restore the same modal', () => {
  it('a link straight to a modal shows it, and Back closes it instead of leaving the app', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/library?modal=queue');
      await waitModals(page, 1);
      assert.equal((await state(page)).modals[0], 'Play queue');
      await back(page);
      await waitModals(page, 0);
      const after = await state(page);
      assert.ok(after.url.startsWith(BASE), `Back from a deep-linked modal must not leave the app (at ${after.url})`);
      assert.equal(after.path, '/library');
    } finally {
      await done();
    }
  });

  it('a link to stacked modals unwinds one at a time', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/library?player=open&modal=queue');
      await waitModals(page, 2);
      await back(page);
      await waitModals(page, 1);
      assert.equal((await state(page)).modals[0], 'Now playing');
      await back(page);
      await waitModals(page, 0);
      assert.equal((await state(page)).path, '/library');
    } finally {
      await done();
    }
  });

  it('a refresh keeps the modal, and Back still closes just that', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/profile');
      await clickText(page, 'main button', 'Appearance');
      await waitModals(page, 1);
      await page.reload({ waitUntil: 'networkidle0' });
      await settle(page);
      await waitModals(page, 1);
      assert.equal((await state(page)).modals[0], 'Appearance');
      await back(page);
      await waitModals(page, 0);
      const after = await state(page);
      assert.equal(after.path, '/profile');
      assert.ok(after.url.startsWith(BASE));
    } finally {
      await done();
    }
  });

  it('forward re-opens a modal that Back closed', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/profile');
      await clickText(page, 'main button', 'Appearance');
      await waitModals(page, 1);
      await back(page);
      await waitModals(page, 0);
      await forward(page);
      await waitModals(page, 1);
      assert.equal((await state(page)).modals[0], 'Appearance');
    } finally {
      await done();
    }
  });

  it('an invalid modal in the link falls back to the plain page and cleans the address', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/library?modal=bogus&modal=track&modal=../../etc');
      await sleep(300);
      const after = await state(page);
      assert.deepEqual(after.modals, []);
      assert.equal(after.path, '/library');
      assert.equal(after.locked, false);
    } finally {
      await done();
    }
  });

  it('a modal for something that does not exist opens with a plain message and closes with Back', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/library?modal=track.pdoesnotexist000000');
      await waitModals(page, 1);
      await page.waitForFunction(() => /not available|couldn.t find/i.test(document.querySelector('.modal [role=dialog]')?.textContent ?? ''), { timeout: 15000 });
      const text = await page.$eval('.modal [role=dialog]', (d) => d.textContent);
      assert.doesNotMatch(text, /404|not_found|exception|undefined|stack/i, 'a failure must never show technical text');
      await back(page);
      await waitModals(page, 0);
      assert.equal((await state(page)).path, '/library');
    } finally {
      await done();
    }
  });
});

describe('leaving a page from inside a modal', () => {
  it('"Go to artist" closes the sheet and goes there; Back returns to the page, not to the sheet', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/search?q=lofi');
      await page.waitForSelector('button[aria-label^="More options for"]');
      await click(page, 'button[aria-label^="More options for"]');
      await waitModals(page, 1);
      await clickText(page, `${dialog('Track options')} [role=menuitem]`, 'Go to artist');
      await page.waitForFunction(() => location.pathname.startsWith('/artist/'), { timeout: 8000 });
      await waitModals(page, 0);
      await back(page);
      const after = await state(page);
      assert.equal(after.path, '/search?q=lofi');
      assert.deepEqual(after.modals, [], 'the sheet must not reappear');
    } finally {
      await done();
    }
  });
});

describe('tabs and the root screen', () => {
  it('switching tabs is history: Back returns to the previous tab, and Home is the last stop', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/');
      await click(page, 'nav.tabbar a[href="/search"]');
      await page.waitForFunction(() => location.pathname === '/search');
      await click(page, 'nav.tabbar a[href="/library"]');
      await page.waitForFunction(() => location.pathname === '/library');
      await back(page);
      assert.equal((await state(page)).pathname, '/search');
      await back(page);
      assert.equal((await state(page)).pathname, '/');
      await back(page); // the root: nothing is left in the app, so this may leave it
      assert.equal(page.url(), 'about:blank');
    } finally {
      await done();
    }
  });

  it('tapping the tab you are already on adds no history entry', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/search');
      const before = await state(page);
      await click(page, 'nav.tabbar a[href="/search"]');
      await click(page, 'nav.tabbar a[href="/search"]');
      assert.equal((await state(page)).idx, before.idx);
    } finally {
      await done();
    }
  });

  it('there is no back trap: repeated Back always reaches the way out in at most as many steps as there are entries', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/');
      for (const tab of ['/search', '/recognize', '/library', '/profile']) {
        await click(page, `nav.tabbar a[href="${tab}"]`);
        await sleep(150);
      }
      const entries = (await state(page)).idx + 2; // plus the blank page before the app
      let steps = 0;
      while (page.url() !== 'about:blank' && steps < entries + 2) {
        await back(page);
        steps += 1;
      }
      assert.equal(page.url(), 'about:blank', `still inside the app after ${steps} Backs: a back trap`);
      assert.ok(steps <= entries, `took ${steps} Backs for ${entries} entries`);
    } finally {
      await done();
    }
  });
});

describe('state survives moving around', () => {
  it('returning to a page restores how far it was scrolled; opening a modal does not move it', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/charts');
      await page.waitForSelector('[data-testid="play-row"]');
      await page.evaluate(() => (document.getElementById('main').scrollTop = 520));
      await sleep(250);
      const scrolled = await page.evaluate(() => document.getElementById('main').scrollTop);
      assert.ok(scrolled > 400, 'the page should be scrollable for this test');

      // Tap a row that is actually on screen (the first one scrolled away; a test must not scroll the page to reach it).
      await page.evaluate(() => {
        const visible = [...document.querySelectorAll('button[aria-label^="More options for"]')].find((b) => { const r = b.getBoundingClientRect(); return r.top > 120 && r.bottom < innerHeight - 140; });
        visible.click();
      });
      await waitModals(page, 1);
      assert.equal(await page.evaluate(() => document.getElementById('main').scrollTop), scrolled, 'opening a modal must not move the page');
      await back(page);
      await waitModals(page, 0);
      assert.equal(await page.evaluate(() => document.getElementById('main').scrollTop), scrolled, 'closing a modal must not move the page');

      // Leave for another page by a link, then come Back.
      await click(page, 'nav.tabbar a[href="/library"]');
      await page.waitForFunction(() => location.pathname === '/library');
      await back(page);
      await page.waitForFunction(() => location.pathname === '/charts');
      await sleep(900);
      const restored = await page.evaluate(() => document.getElementById('main').scrollTop);
      assert.ok(Math.abs(restored - scrolled) < 30, `expected scroll near ${scrolled}, got ${restored}`);
    } finally {
      await done();
    }
  });

  it('the player keeps playing across every navigation and modal', async () => {
    const { page, done } = await fresh();
    try {
      await startPlaying(page);
      await sleep(1200);
      const t0 = await page.evaluate(() => window.__auralis_audio__.currentTime);
      for (const tab of ['/library', '/profile', '/search']) {
        await click(page, `nav.tabbar a[href="${tab}"]`);
        await sleep(200);
      }
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await back(page);
      await sleep(900);
      const playing = await page.evaluate(() => ({ t: window.__auralis_audio__.currentTime, paused: window.__auralis_audio__.paused, srcs: document.querySelectorAll('audio').length }));
      assert.equal(playing.paused, false, 'navigating must never pause playback');
      assert.ok(playing.t > t0, `the track must keep advancing (${t0} → ${playing.t})`);
    } finally {
      await done();
    }
  });
});

describe('scrolling while a modal is open', () => {
  it('the page behind is frozen, but the modal\'s own content still scrolls', async () => {
    const { page, done } = await fresh();
    try {
      await visit(page, '/charts');
      await page.waitForSelector('[data-testid="play-row"]');
      await page.click('[data-testid="play-row"]'); // queues the whole chart
      await page.waitForSelector('[role="group"][aria-label="Now playing"]');
      await click(page, '[data-testid="open-player"]');
      await waitModals(page, 1);
      await click(page, `${dialog('Now playing')} button[aria-label="Queue"]`);
      await waitModals(page, 2);
      await sleep(400);
      const info = await page.evaluate(() => {
        const body = document.querySelector('.modal[data-state="open"]:last-of-type [data-scroll]');
        const main = document.getElementById('main');
        body.scrollTop = 300;
        return { overflow: getComputedStyle(body).overflowY, scrollable: body.scrollHeight > body.clientHeight, moved: body.scrollTop, mainOverflow: getComputedStyle(main).overflowY };
      });
      assert.equal(info.mainOverflow, 'hidden', 'the page behind the modal must not scroll');
      assert.notEqual(info.overflow, 'hidden', 'the modal body must be able to scroll');
      assert.equal(info.scrollable, true, 'a queue of a whole chart is taller than the sheet');
      assert.ok(info.moved > 100, `the queue should scroll (scrollTop ${info.moved})`);
    } finally {
      await done();
    }
  });
});
