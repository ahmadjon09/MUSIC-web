// End-to-end HTTP contract against synthetic catalog fixtures, never a production catalog.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { buildApp } from "../backend/src/app.js";
import { database } from "../backend/src/db.js";
const port = Number(process.env.PORT || 7860);
const base = `http://127.0.0.1:${port}`;
const rows = Array.from({ length: 30 }, (_, i) => ({
  title: `Integration song ${i}`,
  artist: "Integration artist",
  duration: 180,
  genre: "jazz",
  provider: "provider_alpha",
  stream_url: "https://example.com/audio.mp3",
  metadata_verified: true,
}));
const db = database(":memory:");
const app = await buildApp({
  db,
  websiteDist: resolve("client/dist"),
  providers: [{ search: async () => rows }, { search: async () => [] }],
  remote: async () =>
    new Response("abc", {
      status: 206,
      headers: {
        "content-type": "audio/mpeg",
        "content-range": "bytes 0-2/9",
        "accept-ranges": "bytes",
      },
    }),
});
await app.listen({ host: "127.0.0.1", port });
try {
  const home = await fetch(base + "/");
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Integration song 0/);
  assert.doesNotMatch(html, /<title>Auralis Audio Studio/);
  const asset = html.match(/(?:src|href|component-url)="(\/_astro\/[^" ]+)"/);
  assert.ok(asset, "built website must load its assets");
  assert.equal((await fetch(base + asset[1])).status, 200);
  assert.equal((await fetch(base + "/account")).status, 200);
  const signup = await fetch(base + "/api/v1/auth/signup", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({
      email: "listener@example.test",
      password: "integration-password-123",
    }),
  });
  assert.equal(signup.status, 201);
  assert.ok((await signup.json()).avatar.includes("<svg"));
  const cookie = signup.headers.get("set-cookie").split(";")[0];
  const me = await fetch(base + "/api/v1/auth/me", { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).email, "listener@example.test");
  const search = await fetch(base + "/api/v1/search?q=jazz");
  assert.equal(search.status, 200);
  const track = (await search.json()).items[0];
  const ticket = await (
    await fetch(base + "/api/v1/resolve/" + track.id)
  ).json();
  assert.equal(ticket.stream_url, "/media/stream/" + track.id);
  const audio = await fetch(base + ticket.stream_url, {
    headers: { range: "bytes=0-2" },
  });
  assert.equal(audio.status, 206);
  assert.equal(await audio.text(), "abc");
  const event = await fetch(base + "/api/v1/events", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ track_id: track.id, kind: "play" }),
  });
  assert.equal(event.status, 200);
  const history = await (
    await fetch(base + "/api/v1/history", { headers: { cookie } })
  ).json();
  assert.equal(history.items.length, 1);
  await fetch(base + "/api/v1/auth/logout", {
    method: "POST",
    headers: { cookie },
  });
  assert.equal(
    (await fetch(base + "/api/v1/auth/me", { headers: { cookie } })).status,
    401,
  );
  assert.equal((await fetch(base + "/api/not-a-route")).status, 404);
  console.log(
    "Web app integration passed: SSR songs, assets, account session, search, Range playback and listening history.",
  );
} finally {
  await app.close();
  db.close();
}
