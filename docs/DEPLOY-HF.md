# DEPLOY — Hugging Face Space (server only)

Faqat `server/` deploy qilinadi. `client/` alohida (Cloudflare) qoladi va
Space'ga `PUBLIC_API_BASE=https://<space-host>` bilan ulanadi.

## 1. Space yaratish (bir marta)

1. huggingface.co → **New Space** → SDK: **Gradio** → **Blank** template.
   (ZeroGPU faqat Gradio SDK'da ishlaydi — `sdk: docker` bo'lsa
   "ZeroGPU is only available on Gradio SDK" xatosi chiqadi.)
2. Nom: masalan `auralis-api` → Space id: `<username>/auralis-api`.
3. `server/README.md` dagi frontmatter (`sdk: gradio`, `sdk_version`,
   `app_file: app.py`) aynan shu Space uchun yozilgan — o'zgartirmang.
4. Space build bo'lgach: **Space → Settings → Hardware → ZeroGPU** ni tanlang.

## 2. GitHub sozlamalari (bir marta)

Repo → **Settings → Secrets and variables → Actions**:

| Tur | Nom | Qiymat |
| --- | --- | --- |
| Secret | `HF_TOKEN` | huggingface.co/settings/tokens → **Write** rolli token |
| Variable | `HF_SPACE_ID` | `<username>/auralis-api` |
| Variable (ixtiyoriy) | `HF_SPACE_HOST` | Custom domain bo'lsa; aks holda `<username>-auralis-api.hf.space` |

Space'ning o'zida (**Space → Settings → Variables and secrets**) server
secretlarini kiriting: kamida `SESSION_SECRET`, kerak bo'lsa
`ALLOWED_ORIGINS` (client domeni), `TURNSTILE_SECRET`.

## 3. Deploy

- **Avtomatik:** `main` ga **har bir commit** push qilinsa
  `.github/workflows/deploy-huggingface.yml` ishlaydi — bitta oddiy job:
  clone → `server/` ni to'liq almashtirish (rsync --delete) → **force-push**.
  Health-check ham, kutish ham yo'q: build holati Space sahifasining
  o'zida ko'rinadi. Yangi commit kelsa eski deploy bekor qilinadi
  (`cancel-in-progress`) — navbat to'planmaydi.
- **Qo'lda (Actions UI):** Actions → *Deploy server to Hugging Face Space* →
  Run workflow (`space_id` ni o'sha yerda ham berish mumkin).
- **Qo'lda (lokal):**
  ```bash
  HF_TOKEN=hf_xxx HF_SPACE_ID=<username>/auralis-api bash scripts/deploy_hf.sh
  ```

## 4. Tekshirish

```bash
curl https://<username>-auralis-api.hf.space/api/v1/healthz
# {"status":"ok","version":"1.0.0", ...}
```

Muammo bo'lsa: Space sahifasi → **Logs** (build/runtime). Eng ko'p uchraydigani:
token *read-only* bo'lishi, `HF_SPACE_ID` xato yozilishi, yoki Space'da
`SESSION_SECRET` yo'qligi.

## 5. `403 forbidden_origin` / bo'sh katalog — diagnostika

Ikkita alohida holat bor va ular tashqaridan bir xil ko'rinadi ("hech qanday
trek yo'q"), shuning uchun birinchi qadam — qaysi biri ekanini aniqlash.

**A) `session` 200, qolgan hammasi 403 `forbidden_origin`.**
Server ishlayapti, lekin so'rov yuborgan sayt `ALLOWED_ORIGINS` ro'yxatida yo'q.
Endi kodda himoya qilingan:

- `ALLOWED_ORIGINS` bo'sh qolsa ham sukut qiymati repo'dagi ikki domenni
  (`auralis-client.maxmudov8883.workers.dev` va `ahmadjon09-fd33d.hf.space`)
  qamrab oladi (`src/core/config.py`: `DEFAULT_ALLOWED_ORIGINS`).
- CORS va origin tekshiruvi **bitta** `OriginPolicy` dan o'qiydi — ilgari ikki
  joyda ikki xil hisoblanardi va aynan shu "200 / 403" bo'linishini berardi.
- Har bir rad javobi `data.error.origin` va `hint` maydonlarini qaytaradi, logda
  esa `auralis.origin` "origin rejected" yozuvi bo'ladi.
- Startup logida `allowed_origins` ro'yxati ko'rinadi; faqat localhost bo'lsa
  alohida WARNING chiqadi.

Domenni o'zgartirsangiz (yoki `*.workers.dev` preview'lar uchun) yulduzcha
ishlatish mumkin:

```text
ALLOWED_ORIGINS=https://*.workers.dev,https://ahmadjon09-fd33d.hf.space
```

`*` faqat subdomen uchun; `https://evil-workers.dev` kabi o'xshash domenlar
o'tmaydi va `*` sxemani almashtirmaydi.

**B) Hamma endpoint 502 `upstream_error`, katalog bo'sh.**
Demak SoundCloud'ga `client_id` olinmayapti (odatda yt-dlp eskirgan). Tekshirish:

```bash
curl https://<space>/api/v1/healthz
# "upstream":{"soundcloud":{"last_error":"yt-dlp could not obtain a SoundCloud client_id", ...}}
```

`/healthz` endi oxirgi upstream natijasini ko'rsatadi (`degraded` bo'ladi), va
to'liq tekshiruv uchun sessiya bilan:

```bash
curl https://<space>/api/v1/diagnostics/catalog -H "X-Session-Token: <token>"
```

u `client_id` / `charts` / `search` yo'llarining har biri uchun `ok`, `items`,
`error` qaytaradi. `YtDlpKeeper` fon rejimida yt-dlp'ni yangilab qayta urinadi;
qo'lda hal qilish uchun Space'ni **Restart** qiling (yoki `YTDLP_AUTOUPDATE_HOURS`
ni kichraytiring). Chart endpointi vaqtincha bo'sh qaytsa, `/charts` endi
qidiruvdan yig'ilgan ro'yxatga tushadi — bosh sahifa bo'sh qolmaydi.
