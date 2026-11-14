import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { hash, verify, Algorithm } from "@node-rs/argon2";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { Readable } from "node:stream";
import { database } from "./db.js";
import { providers, betaStream } from "./providers.js";
import { Catalog, avatar } from "./catalog.js";
import { remote, limitedBody } from "./security.js";
import { registerStudio } from "./studio.js";
import { registerWebsite } from "./website.js";
const digest = (t) => createHash("sha256").update(t).digest("hex");
const generic = {
  error: {
    code: "temporarily_unavailable",
    message: "Search service is warming up",
  },
};
export async function buildApp(options = {}) {
  const transport = options.remote || remote;
  const db = options.db || database(),
    catalog = new Catalog(db, options.providers || providers(db));
  const app = Fastify({
    logger: false,
    bodyLimit: 16384,
    trustProxy: process.env.TRUST_PROXY === "true",
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    allowList: (request) => !/^\/(api|media|studio)(\/|$)/.test(request.url),
  });
  app.decorate("db", db);
  app.decorate("catalog", catalog);
  app.setErrorHandler((err, req, reply) =>
    reply
      .code(err.statusCode === 429 ? 429 : err.statusCode === 400 ? 400 : 503)
      .send(generic),
  );
  app.setNotFoundHandler((req, reply) =>
    reply
      .code(404)
      .send({ error: { code: "not_found", message: "Not available" } }),
  );
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("Cache-Control", "no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer");
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      req.headers.origin &&
      req.headers.origin !== process.env.SITE_ORIGIN &&
      new URL(req.headers.origin).host !== req.headers.host
    )
      return reply.code(403).send(generic);
    const token = req.cookies.auralis_auth;
    req.user = token
      ? db
          .prepare(
            "SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?",
          )
          .get(digest(token), Date.now())?.user_id
      : null;
  });
  const requireUser = (req, reply) => {
    if (!req.user) {
      reply.code(401).send({
        error: { code: "session_required", message: "Please sign in" },
      });
      return false;
    }
    return true;
  };
  const profile = (id) =>
    db
      .prepare("SELECT id,email,display_name,avatar FROM users WHERE id=?")
      .get(id);
  async function issue(id, reply) {
    const token = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      digest(token),
      id,
      Date.now() + 30 * 86400000,
    );
    reply.setCookie("auralis_auth", token, {
      path: "/",
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 30 * 86400,
    });
    return profile(id);
  }
  const credentials = {
    body: {
      type: "object",
      required: ["email", "password"],
      additionalProperties: false,
      properties: {
        email: {
          type: "string",
          minLength: 3,
          maxLength: 254,
          pattern: "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
        },
        password: { type: "string", minLength: 10, maxLength: 128 },
      },
    },
  };
  app.post(
    "/api/v1/auth/signup",
    {
      schema: credentials,
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const email = req.body.email.toLowerCase().trim(),
        id = randomUUID();
      const names = ["Echo", "Luna", "Amber", "Willow", "Velvet", "Nova"],
        tails = ["Nomad", "Vibe", "Finch", "Meadow", "Orbit", "Ripple"];
      const name =
        names[Math.floor(Math.random() * names.length)] +
        tails[Math.floor(Math.random() * tails.length)] +
        randomBytes(3).toString("hex");
      const password = await hash(req.body.password, {
        algorithm: Algorithm.Argon2id,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      });
      try {
        db.prepare("INSERT INTO users VALUES(?,?,?,?,?,?)").run(
          id,
          email,
          password,
          name,
          avatar(id),
          Date.now(),
        );
      } catch {
        return reply.code(409).send({
          error: {
            code: "account_unavailable",
            message: "Unable to create account with these details",
          },
        });
      }
      return reply.code(201).send(await issue(id, reply));
    },
  );
  const dummy = await hash(randomBytes(32), {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  app.post(
    "/api/v1/auth/login",
    {
      schema: credentials,
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (req, reply) => {
      const u = db
        .prepare("SELECT * FROM users WHERE email=?")
        .get(req.body.email.toLowerCase().trim());
      const valid = await verify(u?.password_hash || dummy, req.body.password);
      if (!u || !valid)
        return reply.code(401).send({
          error: {
            code: "invalid_credentials",
            message: "Email or password is incorrect",
          },
        });
      return issue(u.id, reply);
    },
  );
  app.post("/api/v1/auth/logout", async (req, reply) => {
    if (req.cookies.auralis_auth)
      db.prepare("DELETE FROM sessions WHERE token_hash=?").run(
        digest(req.cookies.auralis_auth),
      );
    reply.clearCookie("auralis_auth", { path: "/" });
    return { ok: true };
  });
  app.get("/api/v1/auth/me", async (req, reply) =>
    requireUser(req, reply) ? profile(req.user) : undefined,
  );
  app.post("/api/v1/session", async () => ({
    token: "guest",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    verified: false,
    ttl: 3600,
  }));
  const list = async (rows, min, req, reply) => {
    if (rows.length < min) return reply.code(503).send(generic);
    // Limit metadata concurrency and work per response.
    const head = rows.slice(0, 5);
    for (let i = 0; i < head.length; i += 2)
      await Promise.all(
        head.slice(i, i + 2).map(async (t, j) => {
          head[i + j] = await catalog.inspect(t);
        }),
      );
    const merged = [...head, ...rows.slice(5)];
    return {
      items: catalog.rank(merged, req.user).map((t) => catalog.public(t)),
      next_cursor: null,
    };
  };
  app.get("/api/v1/search", async (req, reply) => {
    const q = String(req.query.q || "")
      .trim()
      .slice(0, 200);
    if (!q) return reply.code(400).send(generic);
    if (req.query.type && req.query.type !== "tracks")
      return { items: [], next_cursor: null };
    return list(await catalog.search(q, 5), 5, req, reply);
  });
  app.get("/api/v1/search/suggest", async (req) => ({
    tracks: (await catalog.search(String(req.query.q || "").slice(0, 200), 5))
      .slice(0, 5)
      .map((t) => catalog.public(t)),
    artists: [],
  }));
  app.get("/api/v1/charts", async (req, reply) =>
    list(await catalog.search("popular music", 20, true), 20, req, reply),
  );
  app.get("/api/v1/recommendations", async (req, reply) =>
    list(await catalog.recommend(req.user), 20, req, reply),
  );
  app.get("/api/v1/genres", async () =>
    ["indie", "electronic", "jazz", "pop", "rock", "ambient"].map((slug) => ({
      slug,
      name: slug[0].toUpperCase() + slug.slice(1),
      blurb: "Find your next listen.",
    })),
  );
  app.get("/api/v1/genres/:slug", async (req, reply) =>
    list(
      await catalog.search(req.params.slug.slice(0, 80), 20),
      20,
      req,
      reply,
    ),
  );
  app.get("/api/v1/tracks/:id", async (req, reply) => {
    let t = catalog.row(req.params.id);
    if (!t) return reply.code(404).send(generic);
    t = await catalog.inspect(t);
    return { track: catalog.public(t) };
  });
  app.get("/api/v1/tracks/:id/related", async (req, reply) => {
    const t = catalog.row(req.params.id);
    return list(await catalog.search(t?.artist || "music", 5), 5, req, reply);
  });
  function artistTracks(id) {
    return db
      .prepare("SELECT id FROM tracks")
      .all()
      .map((row) => catalog.row(row.id))
      .filter((t) => catalog.public(t).artist.id === id);
  }
  app.get("/api/v1/artists/:id", async (req, reply) => {
    const rows = artistTracks(req.params.id);
    if (!rows.length) return reply.code(404).send(generic);
    const ref = catalog.public(rows[0]).artist;
    return {
      ...ref,
      banner_url: null,
      bio: "",
      followers_count: 0,
      followings_count: 0,
      track_count: rows.length,
      playlist_count: 0,
      likes_count: 0,
      reposts_count: 0,
      city: null,
      country_code: null,
      created_at: null,
      permalink_url: `/artist/${ref.id}`,
    };
  });
  app.get("/api/v1/artists/:id/tracks", async (req, reply) => {
    const rows = artistTracks(req.params.id);
    if (!rows.length) return reply.code(404).send(generic);
    return { items: rows.map((t) => catalog.public(t)), next_cursor: null };
  });
  app.get("/api/v1/resolve/:id", async (req, reply) => {
    const t = catalog.row(req.params.id);
    if (!t) return reply.code(404).send(generic);
    return {
      track_id: t.id,
      stream_url: `/media/stream/${t.id}`,
      duration_ms: (t.duration || 0) * 1000,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      format: "mp3",
      prefetch_url: null,
    };
  });
  app.post("/api/v1/prefetch/:id", async () => ({ status: "skipped" }));
  app.get("/api/v1/lyrics/:id", async () => ({
    type: "none",
    lines: [],
    source: "",
    plain: null,
    instrumental: false,
  }));
  app.post(
    "/api/v1/events",
    {
      schema: {
        body: {
          type: "object",
          required: ["track_id", "kind"],
          additionalProperties: false,
          properties: {
            track_id: { type: "string", maxLength: 64 },
            kind: { enum: ["play", "skip", "like"] },
          },
        },
      },
    },
    async (req, reply) => {
      if (!requireUser(req, reply)) return;
      if (!catalog.row(req.body.track_id)) return reply.code(404).send(generic);
      db.prepare(
        "INSERT INTO user_events(user_id,track_id,kind,at) VALUES(?,?,?,?)",
      ).run(req.user, req.body.track_id, req.body.kind, Date.now());
      return { ok: true };
    },
  );
  app.get("/api/v1/history", async (req, reply) => {
    if (!requireUser(req, reply)) return;
    return {
      items: db
        .prepare(
          "SELECT track_id,kind,at FROM user_events WHERE user_id=? ORDER BY at DESC LIMIT 200",
        )
        .all(req.user),
    };
  });
  app.get("/api/v1/playlists", async (req, reply) => {
    if (!requireUser(req, reply)) return;
    return {
      items: db
        .prepare("SELECT id,title,created_at FROM playlists WHERE user_id=?")
        .all(req.user),
    };
  });
  app.post(
    "/api/v1/playlists",
    {
      schema: {
        body: {
          type: "object",
          required: ["title", "track_ids"],
          properties: {
            title: { type: "string", minLength: 1, maxLength: 100 },
            track_ids: {
              type: "array",
              maxItems: 200,
              uniqueItems: true,
              items: { type: "string", maxLength: 64 },
            },
          },
        },
      },
    },
    async (req, reply) => {
      if (!requireUser(req, reply)) return;
      const id = randomUUID();
      if (req.body.track_ids.some((t) => !catalog.row(t)))
        return reply.code(400).send(generic);
      db.exec("BEGIN");
      try {
        db.prepare("INSERT INTO playlists VALUES(?,?,?,?)").run(
          id,
          req.user,
          req.body.title,
          Date.now(),
        );
        req.body.track_ids.forEach((t, i) =>
          db.prepare("INSERT INTO playlist_tracks VALUES(?,?,?)").run(id, t, i),
        );
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      return { id };
    },
  );
  app.get("/api/v1/playlists/:id", async (req, reply) => {
    if (!requireUser(req, reply)) return;
    const p = db
      .prepare("SELECT * FROM playlists WHERE id=? AND user_id=?")
      .get(req.params.id, req.user);
    if (!p) return reply.code(404).send(generic);
    return {
      id: p.id,
      title: p.title,
      tracks: db
        .prepare(
          "SELECT track_id FROM playlist_tracks WHERE playlist_id=? ORDER BY position",
        )
        .all(p.id)
        .map((t) => catalog.public(catalog.row(t.track_id))),
    };
  });
  app.get("/media/avatar/:id", async (req, reply) =>
    reply
      .type("image/svg+xml")
      .send(avatar(catalog.row(req.params.id)?.title || req.params.id)),
  );
  app.get("/media/artwork/:id", async (req, reply) => {
    const t = catalog.row(req.params.id);
    try {
      if (t?.cover)
        return reply
          .type(t.cover.mime)
          .send(Buffer.from(t.cover.data, "base64"));
      if (!t?.artwork_url) throw Error();
      const r = await transport(t.artwork_url);
      if (
        !r.ok ||
        !/^image\/(jpeg|png|webp)(;|$)/.test(
          r.headers.get("content-type") || "",
        )
      ) {
        await r.body?.cancel();
        throw Error();
      }
      return reply
        .type(r.headers.get("content-type"))
        .send(await limitedBody(r, 3_000_000));
    } catch {
      return reply
        .type("image/svg+xml")
        .send(avatar(catalog.row(req.params.id)?.title || req.params.id));
    }
  });
  app.route({
    method: ["GET", "HEAD"],
    url: "/media/stream/:id",
    handler: async (req, reply) => {
      const t = catalog.row(req.params.id);
      if (!t)
        return reply
          .code(404)
          .send({ error: { message: "Track temporarily unavailable" } });
      const range = req.headers.range;
      if (range && !/^bytes=(\d+-\d*|-\d+)$/.test(range))
        return reply.code(416).send();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const disconnect = () => controller.abort();
      reply.raw.on("close", disconnect);
      try {
        const url =
          t.provider === "provider_beta" ? await betaStream(t) : t.stream_url;
        const r = await transport(url, {
          method: req.method,
          signal: controller.signal,
          headers: range ? { Range: range } : {},
        });
        clearTimeout(timer);
        if (![200, 206, 416].includes(r.status)) {
          await r.body?.cancel();
          throw Error();
        }
        const contentType = r.headers.get("content-type") || "audio/mpeg";
        if (
          r.status !== 416 &&
          !/^(audio\/|application\/octet-stream)/i.test(contentType)
        ) {
          await r.body?.cancel();
          throw Error();
        }
        for (const h of [
          "content-type",
          "content-length",
          "content-range",
          "accept-ranges",
        ])
          if (r.headers.has(h)) reply.header(h, r.headers.get(h));
        reply.code(r.status);
        if (req.method === "HEAD" || r.status === 416) {
          await r.body?.cancel();
          return reply.send();
        }
        const body = Readable.fromWeb(r.body);
        body.on("error", () => controller.abort());
        return reply.send(body);
      } catch {
        return reply
          .code(503)
          .send({ error: { message: "Track temporarily unavailable" } });
      } finally {
        clearTimeout(timer);
      }
    },
  });
  app.get("/api/v1/status", async () => {
    const now = Date.now(),
      since = now - 90 * 86400000;
    return {
      observed_at: now,
      providers: ["provider_alpha", "provider_beta"].map((name, index) => {
        const rows = db
          .prepare(
            "SELECT at,latency_ms,outcome FROM provider_health_logs WHERE provider=? AND at>=? ORDER BY at",
          )
          .all(name, since);
        const days = Array.from({ length: 90 }, (_, i) => {
          const date = new Date(now - (89 - i) * 86400000)
            .toISOString()
            .slice(0, 10);
          const r = rows.filter(
            (x) => new Date(x.at).toISOString().slice(0, 10) === date,
          );
          return {
            date,
            samples: r.length,
            uptime: r.length
              ? (r.filter((x) => x.outcome === "ok").length / r.length) * 100
              : null,
            latency_ms: r.length
              ? Math.round(r.reduce((a, b) => a + b.latency_ms, 0) / r.length)
              : null,
            http_5xx: r.filter((x) => x.outcome === "http_5xx").length,
            parse_failures: r.filter((x) => x.outcome === "parse").length,
            error_rate: r.length
              ? r.filter((x) => x.outcome !== "ok").length / r.length
              : null,
          };
        });
        const last = rows.at(-1);
        return {
          id: name,
          label: index ? "Discovery catalog" : "Main catalog",
          state:
            !last || now - last.at > 300000
              ? "unknown"
              : last.outcome === "ok"
                ? "operational"
                : "degraded",
          last_observed_at: last?.at || null,
          days,
        };
      }),
    };
  });
  app.get("/api/v1/healthz", async () => ({
    status: "ok",
    version: "2.0.0",
    environment: "node",
    uptime_seconds: Math.round(process.uptime()),
  }));
  const maintenance = () => {
    db.prepare("DELETE FROM provider_health_logs WHERE at<?").run(
      Date.now() - 90 * 86400000,
    );
    db.prepare("DELETE FROM sessions WHERE expires_at<?").run(Date.now());
    db.prepare("DELETE FROM user_events WHERE at<?").run(
      Date.now() - 90 * 86400000,
    );
  };
  maintenance();
  const cleanup = setInterval(maintenance, 3600000);
  cleanup.unref();
  app.addHook("onClose", async () => clearInterval(cleanup));
  const studioOrigin =
    options.studioOrigin || process.env.GRADIO_INTERNAL_ORIGIN;
  const websiteDist = options.websiteDist || process.env.WEBSITE_DIST;
  if (studioOrigin)
    await registerStudio(app, studioOrigin, { redirectRoot: !websiteDist });
  if (websiteDist) await registerWebsite(app, websiteDist);
  return app;
}
