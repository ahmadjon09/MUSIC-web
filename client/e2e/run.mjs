#!/usr/bin/env node
/**
 * Runs the browser suites against a real stack, starting whatever is not already up:
 *
 *   · the demo API: the real routers, database, ranking and audio cache over a generated,
 *     playable catalogue (server/tests/demo_server.py), on :7861;
 *   · the production preview of the built app, on :4173, which proxies /api to it.
 *
 *   node e2e/run.mjs                    every suite
 *   node e2e/run.mjs back-button pwa    only those
 *
 * Needs `npm run build` first (it builds when dist/client is missing), `pip install lameenc`
 * in the server's environment, and a Chrome: CHROME_PATH, a system Chrome, or the Chromium
 * bundled in @sparticuz/chromium (see launch.mjs). Anything it started it stops again;
 * anything already running is left alone.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const client = resolve(here, '..');
const server = resolve(client, '..', 'server');
const BASE = process.env.BASE || 'http://127.0.0.1:4173';
const API = process.env.API || 'http://127.0.0.1:7861';

const started = [];
let stopping = false;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function reachable(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2500) })).ok;
  } catch {
    return false;
  }
}

async function waitFor(url, label, seconds = 90) {
  for (let i = 0; i < seconds * 2; i += 1) {
    if (await reachable(url)) return;
    await sleep(500);
  }
  throw new Error(`${label} did not come up at ${url} within ${seconds}s`);
}

function start(label, command, args, options) {
  const child = spawn(command, args, { ...options, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (tail = (tail + chunk).slice(-1500)));
  // A server that stops while the suites run is the first thing to suspect when every test
  // starts failing at once, so say so, including when it was killed (then there is no exit code).
  child.on('exit', (code, signal) => {
    if (!stopping) console.error(`\n${label} stopped by itself (exit code ${code}, signal ${signal}). Its last output:\n${tail || '(none)'}\n`);
  });
  started.push(child);
  return child;
}

function stopAll() {
  stopping = true;
  for (const child of started) {
    try {
      process.kill(-child.pid, 'SIGTERM'); // the whole group: npx starts children of its own
    } catch {
      /* already gone */
    }
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stopAll(), process.exit(130)));

async function main() {
  const wanted = process.argv.slice(2);
  const all = readdirSync(here).filter((f) => f.endsWith('.test.mjs')).sort();
  const files = wanted.length ? wanted.map((name) => `${name.replace(/\.test\.mjs$/, '')}.test.mjs`) : all;
  const missing = files.filter((f) => !all.includes(f));
  if (missing.length) throw new Error(`no such suite: ${missing.join(', ')} (have: ${all.map((f) => f.replace('.test.mjs', '')).join(', ')})`);

  if (!existsSync(join(client, 'dist', 'client', 'index.html'))) {
    console.log('dist/client is missing: building the app first');
    await new Promise((done, fail) => spawn('npm', ['run', 'build'], { cwd: client, stdio: 'inherit', env: { ...process.env, LOCAL_API_PROXY: '1' } }).on('exit', (c) => (c ? fail(new Error('build failed')) : done())));
  }

  if (!(await reachable(`${API}/api/v1/healthz`))) {
    const python = [join(server, '.venv', 'bin', 'python'), '/home/user/.venv/bin/python', 'python3'].find((p) => p === 'python3' || existsSync(p));
    process.env.DEMO_ADMIN_EMAIL ||= 'operator@example.test';
    process.env.DEMO_ADMIN_PASSWORD ||= randomBytes(24).toString('base64url');
    console.log(`starting the demo API (${python}) on ${new URL(API).port}`);
    start('demo API', python, ['-m', 'tests.demo_server'], { cwd: server, env: { ...process.env, PORT: new URL(API).port } });
    await waitFor(`${API}/api/v1/healthz`, 'the demo API');
  }
  if (!(await reachable(`${BASE}/`))) {
    console.log(`starting the preview on ${new URL(BASE).port}`);
    start('preview', process.execPath, ['scripts/preview-static.mjs', '--host', '127.0.0.1', '--port', new URL(BASE).port], { cwd: client, env: { ...process.env, LOCAL_API_PROXY: '1' } });
    await waitFor(`${BASE}/`, 'the preview');
  }
  await waitFor(`${BASE}/api/v1/healthz`, 'the API through the preview proxy');

  console.log(`running: ${files.map((f) => f.replace('.test.mjs', '')).join(', ')}\n`);
  const code = await new Promise((done) =>
    spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=2400000', '--test-reporter=spec', ...files], { cwd: here, stdio: 'inherit', env: { ...process.env, BASE } }).on('exit', (c) => done(c ?? 1)),
  );
  return code;
}

main()
  .then((code) => (stopAll(), process.exit(code)))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    stopAll();
    process.exit(1);
  });
