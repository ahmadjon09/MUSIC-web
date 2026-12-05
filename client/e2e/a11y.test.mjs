/**
 * Accessibility, audited by axe-core against the real rendered page: colour contrast as it
 * actually paints (not just as the tokens say), names and roles for assistive technology,
 * landmarks, headings, labels. Every screen and every modal, in both themes, on a phone and
 * a desktop. Serious and critical findings fail; the report lists what and where.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from './test.mjs';
import { launch, newPage, VIEWPORTS } from './launch.mjs';
import { fixtures, seed, settle, sleep, visit, waitModals } from './helpers.mjs';

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const data = await fixtures();
let browser;
before(async () => (browser = await launch(VIEWPORTS['390x844'])));
after(async () => browser?.close());

const ROUTES = [
  ['home', '/'],
  ['search', '/search'],
  ['results', '/search?q=lofi'],
  ['listen', '/recognize'],
  ['library', '/library'],
  ['likes', '/library?tab=likes'],
  ['charts', '/charts'],
  ['genres', '/genres'],
  ['track', `/track/${data.track.id}`],
  ['artist', `/artist/${data.artistId}`],
  ['playlist', `/playlist/${data.playlistId}`],
  ['my playlist', '/playlist/pl_demo'],
  ['profile', '/profile'],
  ['status', '/status'],
  ['about', '/about'],
  ['privacy', '/privacy'],
  ['terms', '/terms'],
  ['dmca', '/dmca'],
  ['404', '/nope'],
];
const MODALS = ['player', 'queue', 'lyrics', `track.${data.track.id}`, `add.${data.track.id}`, 'new-playlist', 'auth.register', 'auth.login', 'edit-profile', 'search', 'theme', 'speed', `share.${data.track.id}`, 'install', 'confirm.sign-out', `image.${data.track.id}`];

async function audit(page, context) {
  // DevTools evaluation installs the auditor without weakening the app's CSP.
  await page.evaluate(AXE);
  const result = await page.evaluate(
    async (selector) => {
      // Gradients and images cannot be judged by a contrast engine; those are reported as "incomplete", not failed.
      const run = await window.axe.run(selector ? { include: [[selector]] } : document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] });
      return run.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 12).map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary || '').split('\n').slice(1, 3).join(' ').slice(0, 220) })) }));
    },
    context,
  );
  return result.filter((v) => v.impact === 'serious' || v.impact === 'critical');
}

const report = (found) => found.map((v) => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.map((n) => `${n.target} — ${n.summary}`).join('\n    ')}`).join('\n  ');

for (const [theme, viewport] of [['dark', '390x844'], ['light', '390x844'], ['dark', '1440x900'], ['light', '1440x900']]) {
  describe(`accessibility: ${theme}, ${viewport}`, () => {
    let page;
    before(async () => {
      ({ page } = await newPage(browser, { viewport: VIEWPORTS[viewport], theme }));
      await seed(page, data);
    });
    after(async () => page?.close());

    for (const [name, path] of ROUTES) {
      it(`${name}: no serious or critical issues`, async () => {
        await visit(page, path);
        await sleep(600);
        await settle(page);
        const found = await audit(page, null);
        assert.equal(found.length, 0, `\n  ${report(found)}`);
      });
    }

    for (const modal of MODALS) {
      it(`modal ${modal.split('.')[0]}: no serious or critical issues`, async () => {
        await visit(page, `/library?modal=${modal}`);
        await waitModals(page, 1);
        await sleep(700);
        const found = await audit(page, '.modal[data-state="open"]');
        assert.equal(found.length, 0, `\n  ${report(found)}`);
      });
    }
  });
}
