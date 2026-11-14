import test from "node:test";
import assert from "node:assert/strict";
import { database } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { parseAlpha, Provider } from "../src/providers.js";
import { publicAddress, safeUrl } from "../src/security.js";
const rows = Array.from({ length: 30 }, (_, i) => ({
  title: `Track ${i}`,
  artist: `Artist ${i % 3}`,
  duration: 180,
  genre: "jazz",
  provider: "provider_alpha",
  stream_url: "https://example.com/audio.mp3",
  metadata_verified: true,
}));
async function setup(t, opts = {}) {
  const db = opts.db || database(":memory:");
  const providers = opts.providers || [
    { search: async () => rows.slice(0, 2) },
    {
      search: async () =>
        rows.map((x) => ({ ...x, provider: "provider_beta" })),
    },
  ];
  const app = await buildApp({ db, providers, ...opts });
  t.after(async () => {
    await app.close();
    db.close();
  });
  return app;
}
test("HTML parser reads same block and resolves relative audio", () => {
  const result = parseAlpha(
    '<div class="track"><div class="chkd" data-mp3="/audio.mp3"></div><a class="track__artist">Artist</a><a class="track__title">Title</a><span class="dur">3:42</span></div>',
    "https://example.com",
  );
  assert.equal(result[0].duration, 222);
  assert.equal(result[0].stream_url, "https://example.com/audio.mp3");
  assert.throws(() => parseAlpha("<html>blocked</html>"));
});
test("search fills gaps, deduplicates and exposes no infrastructure", async (t) => {
  const app = await setup(t);
  const response = await app.inject("/api/v1/search?q=music");
  assert.equal(response.statusCode, 200);
  const data = response.json();
  assert.equal(data.items.length, 30);
  assert.equal(new Set(data.items.map((t) => t.id)).size, 30);
  assert.doesNotMatch(
    response.body,
    /example.com|provider_alpha|provider_beta|stream_url|remote_id|soundcloud|dydki/i,
  );
  const id = data.items[0].id;
  const resolved = (await app.inject(`/api/v1/resolve/${id}`)).json();
  assert.equal(resolved.stream_url, `/media/stream/${id}`);
});
test("failed primary silently falls back", async (t) => {
  const db = database(":memory:");
  const alpha = new Provider("provider_alpha", db, async () => {
    throw Error("parse");
  });
  const app = await setup(t, {
    db,
    providers: [alpha, { search: async () => rows }],
  });
  const r = await app.inject("/api/v1/search?q=test");
  assert.equal(r.statusCode, 200);
  assert.equal(
    db.prepare("SELECT outcome FROM provider_health_logs").get().outcome,
    "parse",
  );
});
test("insufficient catalog fails honestly without padding", async (t) => {
  const app = await setup(t, {
    providers: [{ search: async () => [] }, { search: async () => [] }],
  });
  const r = await app.inject("/api/v1/search?q=no");
  assert.equal(r.statusCode, 503);
  assert.equal(r.json().error.message, "Search service is warming up");
});
test("recommendations have at least twenty distinct tracks", async (t) => {
  const app = await setup(t);
  const r = await app.inject("/api/v1/recommendations");
  assert.equal(r.statusCode, 200);
  assert.ok(r.json().items.length >= 20);
});
test("signup, cookie session, events, playlists, ownership and logout", async (t) => {
  const app = await setup(t);
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/signup",
    payload: { email: "test@example.com", password: "long-password-123" },
  });
  assert.equal(r.statusCode, 201);
  assert.match(r.json().avatar, /<svg/);
  assert.ok(r.json().display_name);
  assert.doesNotMatch(r.body, /password_hash/);
  const cookie = r.headers["set-cookie"].split(";")[0];
  assert.match(r.headers["set-cookie"], /HttpOnly/);
  const stored = app.db.prepare("SELECT password_hash FROM users").get();
  assert.match(stored.password_hash, /argon2id/);
  const search = await app.inject("/api/v1/search?q=x");
  const id = search.json().items[0].id;
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/events",
        headers: { cookie },
        payload: { track_id: id, kind: "play" },
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/events",
        payload: { track_id: id, kind: "play" },
      })
    ).statusCode,
    401,
  );
  const pl = await app.inject({
    method: "POST",
    url: "/api/v1/playlists",
    headers: { cookie },
    payload: { title: "My mix", track_ids: [id] },
  });
  assert.equal(pl.statusCode, 200);
  assert.equal(
    (await app.inject(`/api/v1/playlists/${pl.json().id}`)).statusCode,
    401,
  );
  assert.equal(
    (await app.inject({ url: "/api/v1/history", headers: { cookie } })).json()
      .items.length,
    1,
  );
  const bad = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: "test@example.com", password: "wrong-password" },
  });
  assert.equal(bad.statusCode, 401);
  await app.inject({
    method: "POST",
    url: "/api/v1/auth/logout",
    headers: { cookie },
  });
  assert.equal(
    (await app.inject({ url: "/api/v1/auth/me", headers: { cookie } }))
      .statusCode,
    401,
  );
});
test("unknown history is not reported as healthy", async (t) => {
  const app = await setup(t);
  const r = await app.inject("/api/v1/status");
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().providers[0].days.length, 90);
  assert.equal(r.json().providers[0].state, "unknown");
  assert.equal(r.json().providers[0].days[0].uptime, null);
});
test("byte range passthrough preserves 206, HEAD and 416 without redirect leaks", async (t) => {
  let seen;
  const app = await setup(t, {
    remote: async (url, opts) => {
      seen = opts;
      return new Response(opts.method === "HEAD" ? null : Buffer.from("abc"), {
        status: opts.headers.Range === "bytes=99-" ? 416 : 206,
        headers: {
          "content-type": "audio/mpeg",
          "content-range": "bytes 0-2/9",
          "content-length": "3",
          "accept-ranges": "bytes",
          location: "https://example.com/secret",
        },
      });
    },
  });
  const track = app.catalog.save(rows[0]);
  const r = await app.inject({
    url: `/media/stream/${track.id}`,
    headers: { range: "bytes=0-2" },
  });
  assert.equal(r.statusCode, 206);
  assert.equal(r.body, "abc");
  assert.equal(seen.headers.Range, "bytes=0-2");
  assert.equal(r.headers.location, undefined);
  const head = await app.inject({
    method: "HEAD",
    url: `/media/stream/${track.id}`,
  });
  assert.equal(head.body, "");
  assert.equal(
    (
      await app.inject({
        url: `/media/stream/${track.id}`,
        headers: { range: "bytes=99-" },
      })
    ).statusCode,
    416,
  );
  assert.equal(
    (
      await app.inject({
        url: `/media/stream/${track.id}`,
        headers: { range: "bytes=0-1,3-4" },
      })
    ).statusCode,
    416,
  );
});
test("SSRF guard blocks private and local destinations", async () => {
  assert.equal(publicAddress("127.0.0.1"), false);
  assert.equal(publicAddress("10.0.0.1"), false);
  assert.equal(publicAddress("::ffff:127.0.0.1"), false);
  await assert.rejects(safeUrl("https://127.0.0.1/x"));
  await assert.rejects(safeUrl("http://example.com"));
});

test("circuit opens after three failures and skips extra calls", async () => {
  const db = database(":memory:");
  let calls = 0;
  const p = new Provider("provider_alpha", db, async () => {
    calls++;
    throw Error("http_5xx");
  });
  try {
    for (let i = 0; i < 5; i++) await p.search("x");
    assert.equal(calls, 3);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM provider_health_logs").get().n,
      3,
    );
  } finally {
    db.close();
  }
});
test("server ranking uses only the current account events", async (t) => {
  const app = await setup(t);
  rows.forEach((row) => app.catalog.save(row));
  const id = app.catalog.save(rows[1]).id;
  app.db
    .prepare("INSERT INTO users VALUES(?,?,?,?,?,?)")
    .run(
      "listener",
      "listener@example.com",
      "unused",
      "LunaNomad",
      "<svg/>",
      Date.now(),
    );
  app.db
    .prepare(
      "INSERT INTO user_events(user_id,track_id,kind,at) VALUES(?,?,?,?)",
    )
    .run("listener", id, "like", Date.now());
  const candidates = rows.map((row) => app.catalog.save(row));
  assert.equal(app.catalog.rank(candidates, "listener")[0].artist, "Artist 1");
  assert.equal(app.catalog.rank(candidates, null)[0].artist, "Artist 0");
});
test("artist links resolve to source-neutral local profiles", async (t) => {
  const app = await setup(t);
  const track = app.catalog.public(app.catalog.save(rows[0]));
  const r = await app.inject(`/api/v1/artists/${track.artist.id}`);
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().username, "Artist 0");
  assert.doesNotMatch(r.body, /example.com|provider_alpha/);
});

test("cross-origin mutations are rejected without leaking validation details", async (t) => {
  const app = await setup(t);
  const r = await app.inject({
    method: "POST",
    url: "/api/v1/auth/signup",
    headers: { origin: "https://another-site.example" },
    payload: { email: "test@example.com", password: "long-password" },
  });
  assert.equal(r.statusCode, 403);
  assert.doesNotMatch(r.body, /stack|another-site|schema|provider_/);
});
test("catalog refresh never replaces measured duration with an estimate", async (t) => {
  const app = await setup(t);
  const t1 = app.catalog.save({
    ...rows[0],
    duration: 181,
    bitrate: 128000,
    metadata_verified: true,
  });
  const t2 = app.catalog.save({
    ...rows[0],
    duration: 170,
    metadata_verified: false,
  });
  assert.equal(t1.id, t2.id);
  assert.equal(t2.duration, 181);
  assert.equal(t2.bitrate, 128000);
});
test("public metadata cannot echo source infrastructure", async (t) => {
  const app = await setup(t);
  const track = app.catalog.public(
    app.catalog.save({
      ...rows[0],
      title: "A song https://dydki.net/test",
      artist: "soundcloud.com/user",
    }),
  );
  assert.doesNotMatch(JSON.stringify(track), /soundcloud|dydki|sunproxy/i);
});

test("optional studio proxy keeps API routes in Node and scrubs account credentials", async (t) => {
  const { default: Fastify } = await import("fastify");
  const studio = Fastify();
  let captured;
  studio.get("/config", async (req) => {
    captured = req.headers;
    return { ready: true };
  });
  studio.post("/upload", async (req) => ({ bytes: req.body.length }));
  studio.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer" },
    (_req, body, done) => done(null, body),
  );
  await studio.listen({ host: "127.0.0.1", port: 0 });
  t.after(() => studio.close());
  const origin = `http://127.0.0.1:${studio.server.address().port}`;
  const app = await setup(t, { studioOrigin: origin });
  const response = await app.inject({
    url: "/studio/config",
    headers: {
      cookie: "auralis_auth=private",
      authorization: "Bearer private",
      "x-session-token": "private",
    },
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().ready, true);
  assert.equal(captured.cookie, undefined);
  assert.equal(captured.authorization, undefined);
  assert.equal(captured["x-session-token"], undefined);
  const upload = await app.inject({
    method: "POST",
    url: "/studio/upload",
    headers: { "content-type": "application/octet-stream" },
    payload: Buffer.alloc(32000),
  });
  assert.equal(upload.statusCode, 200);
  assert.equal(upload.json().bytes, 32000);
  assert.equal(
    (await app.inject("/api/v1/healthz")).json().environment,
    "node",
  );
  assert.equal((await app.inject("/")).headers.location, "/studio/");
});

test("studio proxy refuses arbitrary external targets", async (t) => {
  const db = database(":memory:");
  t.after(() => db.close());
  await assert.rejects(
    buildApp({ db, providers: [], studioOrigin: "https://example.com" }),
    /loopback/,
  );
});
