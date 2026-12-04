/**
 * What a visitor's browser actually receives, checked against the names that must stay out
 * of the product (the list is shared with scripts/check_anonymity.py).
 *
 * A source scan proves what is in the files. This proves what leaves the server and what
 * the page does with it: a real session walks the whole app (playing, the player's own
 * screens, recognition, an account, the status page, the legal pages, pages that fail) and
 * every request URL, every request and response header, every text body, every rendered
 * page and everything saved in the browser is read. And the API is probed directly,
 * including the answers to bad requests, because an error body is where a name slips out.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { BASE, bodyText, click, clickText, fixtures, modalReady, startPlaying, visit, waitModals, waitToast } from './helpers.mjs';

const TERMS = JSON.parse(readFileSync(new URL('../../scripts/forbidden_terms.json', import.meta.url), 'utf8')).encoded.map((b) => Buffer.from(b, 'base64').toString());
const PATTERN = new RegExp(TERMS.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
const TEXTUAL = /^(text\/|application\/(json|javascript|x-javascript|manifest\+json|ld\+json|xml)|image\/svg)/i;
const OWN = new URL(BASE).origin;

const data = await fixtures();

/** Where in `text` a forbidden name sits, with a little context; null when there is none. */
function find(text) {
  const match = PATTERN.exec(text);
  return match ? `…${text.slice(Math.max(0, match.index - 30), match.index + match[0].length + 30).replace(/\s+/g, ' ')}…` : null;
}
const shortPath = (url) => {
  try {
    const u = new URL(url);
    return u.pathname + (u.search ? '?…' : '');
  } catch {
    return String(url).slice(0, 60);
  }
};

/** Record everything the page sends and receives, and everything it shows. */
function watch(page) {
  const seen = { urls: new Set(), findings: [], bodies: 0, headers: 0, pages: 0 };
  const note = (where, text) => {
    const hit = find(text);
    if (hit) seen.findings.push(`${where}: ${hit}`);
  };
  page.on('request', (request) => {
    seen.urls.add(request.url());
    note(`request URL ${shortPath(request.url())}`, decodeURIComponent(request.url()));
    for (const [name, value] of Object.entries(request.headers())) note(`request header ${name}`, `${name}: ${value}`);
  });
  page.on('console', (message) => {
    note(`console.${message.type()}`, message.text());
  });
  page.on('response', async (response) => {
    const url = response.url();
    seen.urls.add(url);
    const headers = response.headers();
    for (const [name, value] of Object.entries(headers)) {
      seen.headers += 1;
      note(`response header ${name} (${shortPath(url)})`, `${name}: ${value}`);
    }
    const type = headers['content-type'] ?? '';
    if (!TEXTUAL.test(type) && !/\.(js|css|json|svg|webmanifest|html)(\?|$)/.test(url)) return;
    try {
      const body = await response.text();
      seen.bodies += 1;
      note(`body of ${shortPath(url)}`, body);
    } catch {
      /* a redirect or an aborted request has no body to read */
    }
  });
  /** What this screen shows and keeps: its markup (titles, meta, attributes), and everything in storage. */
  seen.inspect = async (label) => {
    const shown = await page.evaluate(() => ({
      html: document.documentElement.outerHTML,
      storage: JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }),
      resources: performance.getEntriesByType('resource').map((entry) => entry.name),
    }));
    seen.pages += 1;
    note(`page ${label}`, shown.html);
    note(`saved in the browser on ${label}`, shown.storage);
    for (const name of shown.resources) {
      seen.urls.add(name);
      note(`resource on ${label}`, name);
    }
  };
  return seen;
}

describe('a whole session in a browser', () => {
  let browser;
  before(async () => (browser = await launch(VIEWPORTS['390x844'])));
  after(async () => browser?.close());

  it('contacts only its own origin and is shown nothing it must not', async () => {
    const { page } = await newPage(browser, { viewport: VIEWPORTS['390x844'] });
    const seen = watch(page);
    const dialog = (label) => `[role="dialog"][aria-label="${label}"]`;
    const stop = async (label) => seen.inspect(label);
    try {
      // The ordinary tour: every screen a listener reaches.
      for (const path of [
        '/', '/search?q=lofi', '/search?q=jazz&type=artists', '/search?q=evening&type=playlists', '/charts', '/genres', '/genre/lofi',
        `/track/${data.track.id}`, `/artist/${data.artistId}`, `/playlist/${data.playlistId}`,
        '/about', '/privacy', '/terms', '/dmca', '/status',
      ]) {
        await visit(page, path);
        await stop(path);
      }

      // Playing, and the player's own screens: the queue, the lyrics, the cover viewer.
      await startPlaying(page, 'lofi');
      await stop('now playing');
      for (const modal of ['player', 'queue', 'lyrics']) {
        await visit(page, `/?modal=${modal}`);
        await stop(`modal ${modal}`);
      }
      await visit(page, `/?modal=player&modal=image.${data.track.id}`);
      await stop('cover viewer');

      // Recognition, end to end, with a fake microphone.
      await visit(page, '/recognize');
      await click(page, 'button[aria-label="Start listening"]');
      await page.waitForSelector('#found-title', { timeout: 30000 });
      await stop('recognition result');

      // An account: the form, the welcome, the profile with its generated avatar.
      await visit(page, '/profile');
      await clickText(page, 'main button', 'Create account');
      await waitModals(page, 1);
      await modalReady(page, 'Account');
      await page.type(`${dialog('Account')} input[autocomplete=name]`, 'Anon');
      await page.type(`${dialog('Account')} input[type=email]`, `anon.${Date.now()}@example.com`);
      await page.type(`${dialog('Account')} input[autocomplete$="password"]`, 'correct horse battery staple');
      // Registration is two steps: the details, then the terms.
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Continue');
      await page.click(`${dialog('Account')} input[type=checkbox]`);
      await clickText(page, `${dialog('Account')} button[type=submit]`, 'Create account');
      await waitToast(page, 'Welcome', 10000);
      await waitModals(page, 0);
      await stop('profile, signed in');
      await visit(page, '/library');
      await stop('library, signed in');

      // Pages that fail: the listener gets a plain message, and still no name.
      await visit(page, '/no-such-page');
      await stop('a page that does not exist');
      await visit(page, '/track/pdoesnotexist000000');
      await stop('a track that does not exist');
      assert.doesNotMatch(await bodyText(page), /traceback|exception|stack|undefined|\[object/i);

      const outside = [...seen.urls].filter((u) => /^(https?|wss?):/i.test(u) && new URL(u).origin !== OWN);
      assert.deepEqual(outside, [], `the app contacted another origin: ${outside.slice(0, 5).join(', ')}`);
      assert.deepEqual(seen.findings, [], `names found:\n  ${seen.findings.slice(0, 12).join('\n  ')}`);
      // …and the scan really looked: a check that reads nothing passes everything.
      assert.ok(seen.pages >= 25, `inspected ${seen.pages} screens`);
      assert.ok(seen.bodies >= 40, `read ${seen.bodies} response bodies`);
      assert.ok(seen.headers >= 400, `read ${seen.headers} response headers`);
    } finally {
      await page.close();
    }
  });
});

describe('the API, probed directly', () => {
  const session = async () =>
    (await (await fetch(`${BASE}/api/v1/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()).token;

  /** Fetch, then look at status, every header and (when it is text) the body. */
  async function probe(path, { token, method = 'GET', body, headers = {} } = {}) {
    const response = await fetch(`${BASE}${path}`, {
      method,
      body,
      headers: { ...(token ? { 'X-Session-Token': token } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    });
    const text = TEXTUAL.test(response.headers.get('content-type') ?? '') ? await response.text() : (await response.arrayBuffer(), '');
    const all = [...response.headers].map(([k, v]) => `${k}: ${v}`).join('\n');
    return { status: response.status, hit: find(all) ?? find(text), text, headers: response.headers };
  }

  it('answers every read with nothing but our own words and addresses', async () => {
    const token = await session();
    const id = data.track.id;
    const art = data.track.artwork.medium;
    const avatar = data.track.artist.avatar_url;
    const ticket = await (await fetch(`${BASE}/api/v1/resolve/${id}`, { headers: { 'X-Session-Token': token } })).json();
    const paths = [
      '/api/v1/healthz', '/api/v1/uptime', '/api/v1/charts?limit=5', '/api/v1/genres', '/api/v1/genres/lofi?limit=5',
      '/api/v1/search?q=lofi&type=tracks&limit=5', '/api/v1/search?q=lofi&type=artists&limit=5', '/api/v1/search?q=evening&type=playlists&limit=5',
      '/api/v1/search/suggest?q=lo', `/api/v1/tracks/${id}`, `/api/v1/tracks/${id}/related?limit=5`, `/api/v1/tracks/${id}/waveform`,
      `/api/v1/artists/${data.artistId}`, `/api/v1/artists/${data.artistId}/tracks?limit=5`,
      `/api/v1/playlists/${data.playlistId}`, `/api/v1/playlists/${data.playlistId}/related?limit=5`,
      '/api/v1/recommendations?limit=5', `/api/v1/lyrics/${id}`, '/api/v1/diagnostics/catalog',
      art, avatar,
    ].filter(Boolean);
    const leaks = [];
    for (const path of paths) {
      const { status, hit } = await probe(path.replace(BASE, ''), { token });
      assert.ok(status < 500, `${path} answered ${status}`);
      if (hit) leaks.push(`${path}: ${hit}`);
    }
    // the audio itself: headers only (the bytes are synthesized, but the headers are ours)
    const stream = await fetch(`${BASE}${ticket.stream_url.replace(BASE, '')}`, { headers: { Range: 'bytes=0-1023', 'X-Session-Token': token } });
    await stream.arrayBuffer();
    const streamHit = find([...stream.headers].map(([k, v]) => `${k}: ${v}`).join('\n'));
    if (streamHit) leaks.push(`stream headers: ${streamHit}`);
    assert.deepEqual(leaks, []);
  });

  it('answers a bad request with a plain envelope, never with what went wrong inside', async () => {
    const token = await session();
    const cases = [
      ['no such track', `/api/v1/tracks/pdoesnotexist000000`, { token }, 404],
      ['a malformed id', '/api/v1/tracks/!!not-an-id!!', { token }, null],
      ['a missing query', '/api/v1/search', { token }, 400],
      ['an unknown route', '/api/v1/definitely-not-a-route', { token }, 404],
      ['no session at all', '/api/v1/charts', {}, 401],
      ['a wrong method', '/api/v1/charts', { token, method: 'DELETE' }, 405],
      ['a broken body', '/api/v1/auth/login', { token, method: 'POST', body: '{"email":' }, 400],
      ['a forged stream link', `/api/v1/stream/${data.track.id}?s=x&exp=1&sig=forged`, { token }, 403],
      ['a forged image address', '/api/v1/art/u/forged/Zm9yZ2Vk', { headers: { Referer: `${BASE}/` } }, 404],
      ['a wrong password', '/api/v1/auth/login', { token, method: 'POST', body: JSON.stringify({ email: 'nobody@example.com', password: 'whatever-it-is' }) }, 401],
    ];
    const problems = [];
    for (const [name, path, options, expected] of cases) {
      const { status, hit, text } = await probe(path, options);
      if (hit) problems.push(`${name}: ${hit}`);
      if (expected !== null && status !== expected) problems.push(`${name}: expected ${expected}, got ${status}`);
      if (/traceback|exception|File "|at \S+ \(|\.py"|Errno|stack/i.test(text)) problems.push(`${name}: technical detail in the body: ${text.slice(0, 120)}`);
    }
    assert.deepEqual(problems, []);
  });
});
