import { createHash } from "node:crypto";
import { createAvatar } from "@dicebear/core";
import { shapes } from "@dicebear/collection";
import { parseBuffer } from "music-metadata";
import { remote, limitedBody } from "./security.js";
import { betaStream } from "./providers.js";
const neutral = (value) =>
  String(value || "").replace(
    /(?:https?:\/\/)?[^\s]*?(?:dydki|sunproxy|soundcloud)[^\s]*/gi,
    "Music",
  );
export const identity = (t) =>
  `${t.artist.toLowerCase().normalize("NFKC").trim()}|${t.title.toLowerCase().normalize("NFKC").trim()}`;
export const avatar = (seed) => createAvatar(shapes, { seed }).toString();
export function distinct(rows) {
  return [...new Map(rows.map((t) => [identity(t), t])).values()];
}
export class Catalog {
  constructor(db, providers) {
    this.db = db;
    this.providers = providers;
    this.inflight = new Map();
    this.cache = new Map();
  }
  row(id) {
    const r = this.db.prepare("SELECT * FROM tracks WHERE id=?").get(id);
    return r
      ? {
          ...JSON.parse(r.payload),
          id: r.id,
          provider: r.provider,
          remote_id: r.remote_id,
          stream_url: r.stream_url,
          artwork_url: r.artwork_url,
        }
      : null;
  }
  save(t) {
    const key = identity(t),
      id = createHash("sha256").update(key).digest("hex").slice(0, 32);
    const prior = this.row(id);
    const value = { ...prior, ...t, id };
    if (
      prior?.metadata_verified &&
      !t.metadata_verified &&
      prior.provider === t.provider
    ) {
      value.duration = prior.duration;
      value.bitrate = prior.bitrate;
      value.metadata_verified = true;
    }
    this.db
      .prepare(
        `INSERT INTO tracks(id,identity,provider,remote_id,stream_url,artwork_url,payload,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET provider=excluded.provider,remote_id=excluded.remote_id,stream_url=excluded.stream_url,artwork_url=excluded.artwork_url,payload=excluded.payload,updated_at=excluded.updated_at`,
      )
      .run(
        id,
        key,
        value.provider,
        value.remote_id || null,
        value.stream_url || null,
        value.artwork_url || null,
        JSON.stringify(value),
        Date.now(),
      );
    return value;
  }
  public(t) {
    const art =
      t.cover || t.artwork_url
        ? `/media/artwork/${t.id}`
        : `/media/avatar/${t.id}`;
    const artistId = createHash("sha256")
      .update(t.artist)
      .digest("hex")
      .slice(0, 20);
    return {
      id: t.id,
      title: neutral(t.title),
      artist: {
        id: artistId,
        username: neutral(t.artist),
        permalink: artistId,
        avatar_url: null,
        verified: false,
      },
      artwork: { small: art, medium: art, large: art, crop: art },
      duration_ms: Math.round((t.duration || 0) * 1000),
      duration: t.duration || null,
      bitrate: t.bitrate || null,
      metadata_verified: !!t.metadata_verified,
      genre: t.genre ? neutral(t.genre) : null,
      playable: true,
      playback_count: 0,
      likes_count: 0,
      reposts_count: 0,
      comment_count: 0,
      download_count: 0,
      created_at: null,
      display_date: null,
      description: "",
      tags: [],
      permalink_url: `/track/${t.id}`,
      license: null,
      label: null,
      isrc: null,
      album: null,
      waveform_url: null,
      user_favorite: false,
    };
  }
  async search(query, min = 5, trending = false) {
    const key = `${query}:${min}:${trending}`;
    if (this.cache.get(key)?.until > Date.now())
      return this.cache.get(key).rows;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const promise = (async () => {
      let rows = await this.providers[0].search(query, Math.max(min, 30));
      if (distinct(rows).length < min || rows.some((t) => !t.artwork_url)) {
        const beta = await this.providers[1].search(
          query,
          Math.max(min, 50),
          trending,
        );
        const byKey = new Map(beta.map((t) => [identity(t), t]));
        rows = rows.map((t) => ({
          ...t,
          artwork_url: t.artwork_url || byKey.get(identity(t))?.artwork_url,
        }));
        rows = distinct([
          ...rows,
          ...beta.filter((t) => !rows.some((a) => identity(a) === identity(t))),
        ]);
      }
      rows = rows.map((t) => this.save(t));
      if (this.cache.size > 200)
        this.cache.delete(this.cache.keys().next().value);
      if (rows.length >= min)
        this.cache.set(key, { rows, until: Date.now() + 60000 });
      return rows;
    })();
    this.inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(key);
    }
  }
  vector(user) {
    if (!user) return [];
    return this.db
      .prepare(
        `SELECT t.payload,e.kind,e.at FROM user_events e JOIN tracks t ON t.id=e.track_id WHERE e.user_id=? AND e.at>? ORDER BY e.at DESC LIMIT 2000`,
      )
      .all(user, Date.now() - 90 * 86400000)
      .map((e) => ({
        ...JSON.parse(e.payload),
        weight:
          { like: 3, play: 1, skip: -1 }[e.kind] *
          Math.exp(-(Date.now() - e.at) / (30 * 86400000)),
      }));
  }
  rank(rows, user) {
    const vector = this.vector(user);
    const score = (t) =>
      vector.reduce(
        (s, e) =>
          s +
          e.weight *
            ((e.artist === t.artist ? 2 : 0) +
              (t.genre && e.genre === t.genre ? 1 : 0) +
              (t.tempo && e.tempo
                ? Math.max(0, 1 - Math.abs(t.tempo - e.tempo) / 30)
                : 0)),
        0,
      );
    return [...rows].sort((a, b) => score(b) - score(a));
  }
  async recommend(user) {
    const vector = this.vector(user).sort((a, b) => b.weight - a.weight);
    const queries = [
      ...new Set(vector.filter((e) => e.weight > 0).map((e) => e.artist)),
    ].slice(0, 2);
    if (!queries.length) queries.push("popular music");
    let rows = [];
    for (const q of queries) rows.push(...(await this.search(q, 20)));
    if (distinct(rows).length < 20)
      rows.push(
        ...(await this.providers[1].search("", 70, true)).map((t) =>
          this.save(t),
        ),
      );
    for (const q of ["indie", "electronic", "jazz"]) {
      if (distinct(rows).length >= 20) break;
      rows.push(...(await this.search(q, 20)));
    }
    return this.rank(distinct(rows), user).slice(0, 40);
  }
  async inspect(t) {
    if (t.metadata_verified) return t;
    try {
      const url =
        t.provider === "provider_beta" ? await betaStream(t) : t.stream_url;
      const r = await remote(url, {
        headers: { Range: "bytes=0-262143" },
        signal: AbortSignal.timeout(5000),
      });
      if (![200, 206].includes(r.status)) {
        await r.body?.cancel();
        return t;
      }
      // Read only a bounded prefix even when the upstream ignores Range.
      const reader = r.body.getReader();
      let size = 0;
      const chunks = [];
      try {
        while (size < 262144) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = value.subarray(0, 262144 - size);
          chunks.push(chunk);
          size += chunk.length;
        }
      } finally {
        await reader.cancel();
      }
      const metadata = await parseBuffer(
        Buffer.concat(chunks),
        { mimeType: r.headers.get("content-type") || "audio/mpeg" },
        { duration: false, skipCovers: false },
      );
      const picture = metadata.common.picture?.find(
        (p) =>
          /^image\/(jpeg|png|webp)$/.test(p.format) && p.data.length <= 131072,
      );
      return this.save({
        ...t,
        cover: picture
          ? {
              mime: picture.format,
              data: Buffer.from(picture.data).toString("base64"),
            }
          : t.cover,
        duration: metadata.format.duration || t.duration,
        bitrate: metadata.format.bitrate || null,
        metadata_verified: !!metadata.format.duration,
      });
    } catch {
      return t;
    }
  }
}
