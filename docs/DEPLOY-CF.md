# DEPLOY — Cloudflare (client)

`@astrojs/cloudflare` v14 **Workers** uchun mo'ljallangan (Pages emas).
Repo tayyor: build ham, `wrangler deploy --dry-run` ham tekshirilgan.

## Cloudflare dashboard sozlamalari (Workers Builds)

Worker → Settings → Build:

| Sozlama | Qiymat |
| --- | --- |
| Root directory | `client` |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy -c dist/server/wrangler.json` |
| Node version | O'qilishi shart emas: repodagi `client/.nvmrc` (`24`) olinadi; bo'lmasa `NODE_VERSION=24` |

O'zgaruvchilar (Settings → Variables and Secrets, build+runtime):

| Nom | Qiymat |
| --- | --- |
| `PUBLIC_API_BASE` | `https://<username>-auralis-api.hf.space` |
| `PUBLIC_SITE_URL` | Asl domen (canonical/OG uchun) |
| `PUBLIC_TURNSTILE_SITE_KEY` | Ixtiyoriy |

## Lokal deploy

```bash
cd client
npm run deploy:cf        # build:cf + wrangler deploy -c dist/server/wrangler.json
npm run preview:cf       # build:cf + wrangler dev (workerd lokal)
```

## "Build failed" bo'lsa — sabablar (hammasi tuzatilgan)

1. **Node eski** (`>=22.23.4` kerak): Astro darhol to'xtaydi.
   → `client/.nvmrc` + `package.json engines` pinni qo'shildi.
2. **`main` noto'g'ri wrangler config'da**: root `wrangler.jsonc` da
   `main: dist/server/entry.mjs` yozilsa, build hali chiqmagan faylni
   tekshirib yiqiladi. → Root config minimal qoldi; deploy config'ni
   adapter `dist/server/wrangler.json` ga generatsiya qiladi.
3. **SESSION KV**: app Astro session ishlatmaydi, lekin adapter default
   KV talab qilardi. → `session: false` (astro.config.mjs).
4. **nodejs_compat yo'q**: generated config'da flag bo'sh edi.
   → `client/wrangler.jsonc` `compatibility_flags: ["nodejs_compat"]`.
5. **Pages ga deploy qilishga urinish**: output `dist/_worker.js` emas,
   `dist/server` + `dist/client`. Pages emas, **Worker** yarating.
