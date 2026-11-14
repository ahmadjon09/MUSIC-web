import * as cheerio from "cheerio";
import { remote, limitedBody } from "./security.js";
export const ALPHA_ORIGIN = "https://dydki.net";
const agents = [
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
];
export function parseAlpha(html, base = ALPHA_ORIGIN) {
  const $ = cheerio.load(html);
  const rows = [];
  $("div.chkd[data-mp3]").each((_, el) => {
    const node = $(el);
    const block = node.closest(".track").length ? node.closest(".track") : node;
    const title = block.find("a.track__title").text().trim(),
      artist = block.find("a.track__artist").text().trim();
    const parts = block.find("span.dur").text().trim().split(":").map(Number);
    try {
      const stream = new URL(node.attr("data-mp3"), base);
      if (!title || !artist || stream.protocol !== "https:") return;
      rows.push({
        title,
        artist,
        stream_url: stream.href,
        duration:
          parts.length > 1 && parts.every(Number.isFinite)
            ? parts.reduce((a, b) => a * 60 + b, 0)
            : null,
        provider: "provider_alpha",
      });
    } catch {}
  });
  if (!rows.length) throw new Error("parse");
  return rows;
}
export class Provider {
  constructor(name, db, action) {
    this.name = name;
    this.db = db;
    this.action = action;
    this.failures = 0;
    this.openUntil = 0;
    this.tail = Promise.resolve();
    this.pending = 0;
  }
  async search(q, limit = 30, trending = false) {
    if (Date.now() < this.openUntil || this.pending >= 8) return [];
    this.pending++;
    const work = this.tail.then(async () => {
      if (Date.now() < this.openUntil) return [];
      await new Promise((r) => setTimeout(r, 350 + Math.random() * 300));
      const start = Date.now();
      let outcome = "ok";
      try {
        const rows = await this.action(q, limit, trending);
        this.failures = 0;
        return rows;
      } catch (e) {
        if (e.name === "TimeoutError" || e.name === "AbortError")
          e = new Error("timeout");
        outcome = [
          "http_5xx",
          "http_4xx",
          "timeout",
          "parse",
          "unconfigured",
        ].includes(e.message)
          ? e.message
          : "network";
        if (++this.failures >= 3) this.openUntil = Date.now() + 60000;
        return [];
      } finally {
        this.db
          .prepare(
            "INSERT INTO provider_health_logs(provider,at,latency_ms,outcome) VALUES(?,?,?,?)",
          )
          .run(this.name, Date.now(), Date.now() - start, outcome);
      }
    });
    this.tail = work.catch(() => {});
    try {
      return await work;
    } finally {
      this.pending--;
    }
  }
}
async function checked(url, headers = {}) {
  const r = await remote(url, { headers });
  if (r.status !== 200) {
    await r.body?.cancel();
    throw new Error(r.status >= 500 ? "http_5xx" : "http_4xx");
  }
  return r;
}
export function providers(db) {
  return [
    new Provider("provider_alpha", db, async (q) => {
      const url = new URL(ALPHA_ORIGIN);
      url.searchParams.set("mp3", q);
      const r = await checked(url.href, {
        "user-agent": agents[Math.floor(Math.random() * agents.length)],
      });
      return parseAlpha((await limitedBody(r)).toString(), ALPHA_ORIGIN);
    }),
    new Provider("provider_beta", db, async (q, limit, trending) => {
      const token = process.env.PROVIDER_BETA_TOKEN;
      if (!token) throw new Error("unconfigured");
      const root =
        process.env.PROVIDER_BETA_API || "https://api.soundcloud.com";
      const u = new URL(trending ? "/tracks" : "/tracks", root);
      u.searchParams.set("limit", String(Math.min(limit, 100)));
      u.searchParams.set("linked_partitioning", "true");
      if (!trending) u.searchParams.set("q", q);
      else u.searchParams.set("order", "hotness");
      const r = await checked(u.href, { Authorization: `OAuth ${token}` });
      let data;
      try {
        data = JSON.parse((await limitedBody(r)).toString());
      } catch {
        throw new Error("parse");
      }
      const list = Array.isArray(data) ? data : data.collection;
      if (!Array.isArray(list)) throw new Error("parse");
      return list
        .filter(
          (t) =>
            t.streamable !== false && (t.stream_url || t.previewUrl || t.id),
        )
        .map((t) => ({
          provider: "provider_beta",
          remote_id: String(t.urn || t.id),
          title: t.trackName || t.title,
          artist: t.artistName || t.user?.username,
          duration: t.duration ? t.duration / 1000 : null,
          artwork_url: t.artworkUrl100 || t.artwork_url,
          stream_url: t.previewUrl || null,
          genre: t.genre,
          tempo: t.bpm,
        }))
        .filter((t) => t.title && t.artist);
    }),
  ];
}
export async function betaStream(track) {
  if (track.stream_url) return track.stream_url;
  const root = process.env.PROVIDER_BETA_API || "https://api.soundcloud.com";
  const r = await checked(
    new URL(`/tracks/${encodeURIComponent(track.remote_id)}/streams`, root)
      .href,
    { Authorization: `OAuth ${process.env.PROVIDER_BETA_TOKEN}` },
  );
  const data = JSON.parse((await limitedBody(r)).toString());
  const url =
    data.http_mp3_128_url ||
    data.preview_mp3_128_url ||
    data.http_mp3_128?.url ||
    data.http_mp3_128 ||
    data.preview_mp3_128?.url;
  if (typeof url !== "string") throw new Error("unavailable");
  return url;
}
