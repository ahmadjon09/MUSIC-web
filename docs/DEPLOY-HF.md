# DEPLOY — Hugging Face Space (faqat server)

Faqat `server/` deploy qilinadi. Ilova (`client/`) alohida, Cloudflare'da turadi va API'ga
ikki yo'lning biri bilan ulanadi: Worker'ning `/api` proksisi (standart) yoki
`PUBLIC_API_BASE=https://<space-host>` (brauzer to'g'ridan-to'g'ri Space'ga boradi).
Ikkalasi ham [DEPLOY-CF.md](DEPLOY-CF.md) da yozilgan.

## 1. Space yaratish (bir marta)

1. huggingface.co → **New Space** → SDK: **Gradio** → **Blank** template.
   (ZeroGPU faqat Gradio SDK'da ishlaydi — `sdk: docker` bo'lsa
   "ZeroGPU is only available on Gradio SDK" xatosi chiqadi.)
2. Nom: masalan `auralis-api` → Space id: `<username>/auralis-api`.
3. `server/README.md` dagi frontmatter (`sdk: gradio`, `sdk_version`,
   `app_file: app.py`) aynan shu Space uchun yozilgan — o'zgartirmang.
4. Space build bo'lgach: **Space → Settings → Hardware → ZeroGPU** ni tanlang.
5. **Doimiy xotira (tavsiya etiladi).** Hisoblar, tinglash tarixi, yoqtirishlar,
   qidiruvlar va 90 kunlik holat yozuvlari bitta SQLite faylida saqlanadi.
   **Space → Settings → Persistent storage** ni yoqing: u `/data` ga ulanadi va server
   uni o'zi topadi (`DATA_DIR` berilmagan bo'lsa, `/data` yozish mumkin bo'lganda shu
   papka olinadi). Yoqmasangiz ham hammasi ishlaydi, lekin Space qayta ishga
   tushganda hisoblar, tarix va holat yozuvlari **o'chib ketadi**.

## 2. GitHub sozlamalari (bir marta)

Repo → **Settings → Secrets and variables → Actions**:

| Tur | Nom | Qiymat |
| --- | --- | --- |
| Secret | `HF_TOKEN` | huggingface.co/settings/tokens → **Write** rolli token |
| Variable | `HF_SPACE_ID` | `<username>/auralis-api` |
| Variable (ixtiyoriy) | `HF_SPACE_HOST` | Custom domain bo'lsa; aks holda `<username>-auralis-api.hf.space` |

Space'ning o'zida (**Space → Settings → Variables and secrets**) server
sozlamalarini kiriting:

| Nom | Kerakmi | Ma'nosi |
| --- | --- | --- |
| `SESSION_SECRET` | **ha** | sessiya tokenlari va oqim havolalarini imzolash kaliti |
| `ALLOWED_ORIGINS` | kerak bo'lsa | ilova domeni (vergul bilan, `https://*.workers.dev` kabi yulduzcha mumkin) |
| `TURNSTILE_SECRET` | ixtiyoriy | sessiya berishda Cloudflare Turnstile tekshiruvi |
| `DATA_DIR` | ixtiyoriy | ma'lumotlar papkasi (standart: `/data`, bo'lmasa foydalanuvchi papkasi) |
| `DATABASE_PATH` | ixtiyoriy | bazaning to'liq yo'li; berilsa `DATA_DIR` e'tiborsiz qoladi |
| `EXTRACTOR_AUTOUPDATE_HOURS` | ixtiyoriy | oqim ekstraktorini fonda yangilash oralig'i (standart: 8) |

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

`tests/` va `Dockerfile` Space'ga yuborilmaydi (Space ularni o'qimaydi), shuning uchun
`server/tests/demo_server.py` (interfeys va brauzer testlari uchun to'ldirilgan API)
production'ga tushmaydi.

## 4. Tekshirish

```bash
curl https://<username>-auralis-api.hf.space/api/v1/healthz
# {"status":"ok","version":"1.0.0","engine_version":"…","upstream":{"catalogue":{"available":true, …}}, …}
```

Muammo bo'lsa: Space sahifasi → **Logs** (build/runtime). Eng ko'p uchraydigani:
token *read-only* bo'lishi, `HF_SPACE_ID` xato yozilishi, yoki Space'da
`SESSION_SECRET` yo'qligi.

## 5. `403 forbidden_origin` / bo'sh katalog — diagnostika

Ikkita alohida holat bor va ular tashqaridan bir xil ko'rinadi ("hech qanday
trek yo'q"), shuning uchun birinchi qadam — qaysi biri ekanini aniqlash.

**A) `session` 200, qolgan hammasi 403 `forbidden_origin`.**
Server ishlayapti, lekin so'rov yuborgan sayt `ALLOWED_ORIGINS` ro'yxatida yo'q.
Kodda quyidagilar bor:

- `ALLOWED_ORIGINS` bo'sh qolsa ham sukut qiymati repo'dagi ikki domenni
  (`auralis-client.maxmudov8883.workers.dev` va `ahmadjon09-fd33d.hf.space`)
  qamrab oladi (`src/core/config.py`: `DEFAULT_ALLOWED_ORIGINS`).
- CORS va origin tekshiruvi **bitta** `OriginPolicy` dan o'qiydi, shuning uchun
  ikkalasi hech qachon bir-biriga zid chiqmaydi.
- Har bir rad javobi `error.origin` va `error.hint` maydonlarini qaytaradi, logda
  esa "origin rejected" yozuvi bo'ladi.
- Startup logida `allowed_origins` ro'yxati ko'rinadi; faqat localhost bo'lsa
  alohida WARNING chiqadi.

Domenni o'zgartirsangiz (yoki `*.workers.dev` preview'lar uchun) yulduzcha
ishlatish mumkin:

```text
ALLOWED_ORIGINS=https://*.workers.dev,https://ahmadjon09-fd33d.hf.space
```

`*` faqat subdomen uchun; `https://evil-workers.dev` kabi o'xshash domenlar
o'tmaydi va `*` sxemani almashtirmaydi.

**B) Katalog bo'sh, qidiruv va chartlar hech narsa qaytarmayapti.**
Demak katalog manbalaridan biri (yoki ikkalasi) javob bermayapti. Ilova buni
foydalanuvchiga ko'rsatmaydi: qidiruv bo'sh natija beradi, chart zaxira ro'yxatga
tushadi. Operator uchun holat shu yerda:

```bash
curl https://<space>/api/v1/healthz
# "upstream":{"catalogue":{"available":false,"last_error":"unavailable","last_ok_age_s":…, …}}
```

`/healthz` ataylab faqat holat va qisqa kod beradi: manba nomi, manzil yoki istisno
matni hech qachon javobga chiqmaydi. Aniq sabab (qisqa kod bilan) Space'ning
**Logs** bo'limida; u yerda ham manzillar yashiriladi. To'liq tekshiruv uchun sessiya
bilan:

```bash
curl https://<space>/api/v1/diagnostics/catalog -H "X-Session-Token: <token>"
```

U har bir yo'l (`discovery_key`, `discovery_chart`, `discovery_search`,
`primary_search`) uchun `ok`, `items`, `ms` va xato bo'lsa `code` qaytaradi.
Ekstraktor fonda o'zi yangilanadi (`EXTRACTOR_AUTOUPDATE_HOURS`); qo'lda hal qilish
uchun Space'ni **Restart** qiling yoki shu qiymatni kichraytiring.

Agar `/healthz` yoki loglarda asosiy manba (`primary`) `http_404`, `http_403` yoki
`geo_blocked` qaytarsa, bu odatda Space'ning bulut IP-manzili mintaqaviy cheklovga
tushganini anglatadi. Bunday holda Space **Secrets** bo'limiga quyidagini qo'shing:

- `PRIMARY_SOURCE_PROXIES` — vergul bilan ajratilgan HTTP(S) proksi manzillari
  (masalan, `http://user:pass@proxy-host:port`). Har bir blokdan keyin navbatdagi
  proksiga o'tiladi.
- `PRIMARY_SOURCE_URL` — kerak bo'lsa muqobil manzil andozasi (`{query}` bilan).

