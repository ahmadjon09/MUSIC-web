import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
// Static entry point only: no edge code handles API requests or audio.
const target = new URL(
  process.env.APP_ORIGIN || "https://ahmadjon09-fd33d.hf.space",
);
if (
  target.protocol !== "https:" ||
  target.username ||
  target.password ||
  target.pathname !== "/" ||
  target.search ||
  target.hash ||
  target.hostname.endsWith(".workers.dev")
)
  throw new Error("APP_ORIGIN must be the HTTPS Node app origin");
const directory = resolve("dist");
rmSync(directory, { recursive: true, force: true });
mkdirSync(`${directory}/client`, { recursive: true });
mkdirSync(`${directory}/server`, { recursive: true });
writeFileSync(
  `${directory}/client/_redirects`,
  `/* ${target.origin}/:splat 302\n`,
);
writeFileSync(
  `${directory}/client/index.html`,
  '<!doctype html><meta charset="utf-8"><title>Auralis</title><p>Opening your listening space…</p>',
);
const config = {
  name: "auralis-client",
  compatibility_date: "2026-11-14",
  preview_urls: false,
  assets: { directory: "../client" },
};
writeFileSync(
  `${directory}/server/wrangler.json`,
  JSON.stringify(config, null, 2) + "\n",
);
console.log("Built static app redirect; API and media remain on Node.");
