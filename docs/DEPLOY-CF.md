# DEPLOY — Cloudflare (client)

`@astrojs/cloudflare` v14 **Workers** uchun mo'ljallangan (Pages emas).
Repo tayyor: build ham, `wrangler deploy --dry-run` ham tekshirilgan.
Deploy natijasi **bitta** Worker: `auralis-client`. Boshqa Worker, Pages loyihasi
yoki preview Worker kerak emas — sababi quyida.

## Cloudflare dashboard sozlamalari (Workers Builds)

Worker → Settings → Build:

| Sozlama | Qiymat |
| --- | --- |
| Root directory | `client` |
| Build command | `npm run build:cf` |
| Deploy command | `npx wrangler deploy -c dist/server/wrangler.json` |
| Node version | O'qilishi shart emas: repodagi `client/.nvmrc` (`24`) olinadi; bo'lmasa `NODE_VERSION=24` |

## API ulanishi va build-time sozlamalar

Default Cloudflare build (`client/deployment.mjs`):

- Site: `https://auralis-client.maxmudov8883.workers.dev`
- Browser: shu origin'dagi `/api/v1/*` proxy
- Proxy va SSR upstream: `https://ahmadjon09-fd33d.hf.space`

Default qiymatlarni o'zgartirish uchun **build variables** yoki build paytida
mavjud `.env.production` dan foydalaning. Faqat runtime Worker variable qo'shish
oldin build qilingan `import.meta.env`/browser bundle'ni yangilamaydi.

| Build variable | Same-origin proxy uchun qiymat |
| --- | --- |
| `PUBLIC_SITE_URL` | `https://auralis-client.maxmudov8883.workers.dev` |
| `API_BASE_INTERNAL` | `https://ahmadjon09-fd33d.hf.space` |
| `PUBLIC_API_BASE` | Bo'sh yoki umuman berilmagan |
| `ENABLE_API_PROXY` | Default avtomatik; `false` qilib qo'ymang |
| `PUBLIC_TURNSTILE_SITE_KEY` | Backend Turnstile talab qilgandagina mos public site key |

Cloudflare build local/HTTP API URL, protokolsiz site URL yoki Worker'ning o'ziga
qaytadigan API URL bilan davom etmaydi: noto'g'ri sozlama build vaqtida aniqlanadi.
`client/.env.example` lokal muhit uchun; undagi localhost qiymatlarini production'ga
ko'chirmang. Manzillar o'zgarganda qayta **build va deploy** qiling.

HF Space → Settings → Variables:

```text
ALLOWED_ORIGINS=https://auralis-client.maxmudov8883.workers.dev
ENFORCE_ORIGIN=true
```

Oldingi kerakli origin'lar bo'lsa vergul orqali saqlang. `ALLOWED_ORIGINS` sahifa
path'i emas, to'liq `https://` origin bo'lishi kerak. Backend qayta ishga tushganda
sozlama o'qiladi. `SESSION_SECRET` server secret'ida qoladi; uni client'ga ko'chirmang.

Muqobil direct-to-Space rejim uchun `PUBLIC_API_BASE` ni HF origin'iga qo'ying va
qayta build qiling; CORS preflight uchun HF allow-list baribir zarur.

### 403 diagnostikasi

- `/api/v1/healthz` da `error code: 1003`: Cloudflare fetch noto'g'ri upstream'ga,
  jumladan eski `127.0.0.1:7861` fallback'iga ketayotganini tekshiring. Ushbu fix
  Cloudflare build default'ini HF Space'ga o'zgartiradi.
- JSON `error.code=forbidden_origin`: HF `ALLOWED_ORIGINS` ni tekshiring. SSR endi
  `PUBLIC_SITE_URL` asosidagi `Origin` header'ini ham yuboradi.
- `session` da HTTP 400 va Turnstile xabari: backend/client challenge sozlamalari
  mos emas. Bu origin/1003 xatosidan alohida; himoyani shunchaki o'chirmang.
- HTML/text Cloudflare 403: Network → Response hamda Worker loglarini ko'ring;
  WAF yoki platform darajasidagi bloklanish ham bo'lishi mumkin.

Deploy'dan keyingi tekshiruv:

```sh
curl -i https://auralis-client.maxmudov8883.workers.dev/api/v1/healthz
curl -i https://auralis-client.maxmudov8883.workers.dev/api/v1/session \
  -H 'Origin: https://auralis-client.maxmudov8883.workers.dev' \
  -H 'Content-Type: application/json' --data '{}'
```

Health `status=ok`, Turnstile o'chirilgan backend'da session HTTP 200 kutiladi.
Token javobini yoki secret'larni public issue/chat'ga joylamang.

## Worker sonini kamaytirish

Cloudflare'da Worker'lar soni o'z-o'zidan ko'payadi: har bir preview URL, har bir
sinov deploy'i va har bir eski loyiha nomi akkauntda alohida script qoldiradi.
Bu repo uchun to'g'ri holat — **bitta** Worker.

`client/wrangler.jsonc` da shu narsa qulflangan:

| Sozlama | Qiymat | Nega |
| --- | --- | --- |
| `name` | `auralis-client` | bitta nom, bitta Worker |
| `preview_urls` | `false` | har upload uchun alohida preview Worker/URL yaratilmaydi |
| `workers_dev` | `true` | sayt bitta `*.workers.dev` manzilida; qo'shimcha route shart emas |
| `placement` | `smart` | isolate API turgan joyga yaqinlashadi — SSR kutish vaqti qisqaradi |
| `observability.head_sampling_rate` | `0.1` | log hajmi emas, Worker soni emas; shovqinni kamaytiradi |

Lokal sinov endi akkauntga tegmaydi:

```bash
cd client
npm run preview:cf       # build:cf + wrangler dev --local
```

Eski/keraksiz Worker'lar allaqachon yig'ilgan bo'lsa:

```bash
# 1. Avval ro'yxatni ko'ring (hech narsa o'chirilmaydi)
CF_API_TOKEN=... CF_ACCOUNT_ID=... bash scripts/cloudflare_workers_cleanup.sh

# 2. Faqat kerak bo'lsa, o'chirish
CF_API_TOKEN=... CF_ACCOUNT_ID=... bash scripts/cloudflare_workers_cleanup.sh --apply
```

Skript faqat `auralis-` prefiksi bilan boshlanadigan va `KEEP` ro'yxatida
bo'lmagan Worker'larni o'chiradi. Boshqa loyihalaringizga tegmaydi. `KEEP`
default: `auralis-client`.

Pages loyihasi ham qolgan bo'lsa, u bu arxitekturada ishlatilmaydi:

```bash
npx wrangler pages project list
npx wrangler pages project delete <loyiha-nomi>
```

`wrangler deploy` har safar yangi **versiya** yaratadi, yangi Worker emas.
Cloudflare oxirgi 100 tasini o'zi saqlaydi; ularni qo'lda tozalash shart emas.

## Tezlik: nima uchun sahifalar endi tez ochiladi

1. **Edge cache** (`client/src/middleware.ts`): ommaviy sahifalar va katalog
   GET'lari colo ichida saqlanadi. Qoidalar `client/src/lib/cache-policy.ts` da,
   session/stream/resolve/recognize kabi javoblar hech qachon keshlanmaydi.
2. **SSR memoisation** (`client/src/lib/server-api.ts`): bitta isolate ichida
   bir xil so'rov qayta yuborilmaydi.
3. **Prefetch** — navigatsiya havolalari (`data-astro-prefetch="viewport"`)
   ko'rinishida oldindan yuklanadi.
4. **`placement: smart`** — Worker HF Space'ga yaqin joyda ishlaydi.

## Lokal deploy

```bash
cd client
npm run deploy:cf        # build:cf + wrangler deploy -c dist/server/wrangler.json
npm run check:cf         # build:cf + wrangler deploy --dry-run (deploy qilmaydi)
npm run preview:cf       # build:cf + wrangler dev --local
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
