import { Agent } from "undici";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
export function publicAddress(ip) {
  if (ip.includes(":"))
    return !/^(::|fe[89ab]|f[cd]|ff)/i.test(ip) && !ip.includes(".");
  const [a, b] = ip.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19))
  );
}
const dispatcher = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      lookup(hostname, { all: true }).then((addresses) => {
        if (
          !addresses.length ||
          addresses.some((x) => !publicAddress(x.address))
        )
          return callback(new Error("blocked"));
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      }, callback);
    },
  },
});
// The connection lookup repeats validation, so a changed DNS answer cannot reach private addresses.
export async function safeUrl(raw) {
  const u = new URL(raw);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    (u.port && u.port !== "443")
  )
    throw new Error("blocked");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host)
    ? [{ address: host }]
    : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((x) => !publicAddress(x.address)))
    throw new Error("blocked");
  return u;
}
export async function remote(raw, options = {}) {
  let url = raw;
  const signal = options.signal || AbortSignal.timeout(10000);
  for (let i = 0; i < 5; i++) {
    await safeUrl(url);
    const r = await fetch(url, {
      ...options,
      signal,
      redirect: "manual",
      dispatcher,
    });
    if ([301, 302, 303, 307, 308].includes(r.status)) {
      const next = r.headers.get("location");
      await r.body?.cancel();
      if (!next) throw new Error("redirect");
      const target = new URL(next, url);
      if (target.origin !== new URL(url).origin && options.headers) {
        const headers = new Headers(options.headers);
        headers.delete("authorization");
        headers.delete("cookie");
        options = { ...options, headers };
      }
      url = target.href;
      continue;
    }
    return r;
  }
  throw new Error("redirect");
}
export async function limitedBody(response, max = 2_000_000) {
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > max) throw new Error("size");
      chunks.push(chunk);
    }
  } catch (e) {
    throw e;
  }
  return Buffer.concat(chunks);
}
