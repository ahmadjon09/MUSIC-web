# DEPLOY — Hugging Face Space (faqat server)

Faqat `server/` deploy qilinadi. Ilova (`client/`) alohida, Cloudflare'da statik
fayllar sifatida turadi va brauzer API'ga **to'g'ridan-to'g'ri** Space'ga boradi:
Worker'ning `/api` proksisi yo'q. Manzil build vaqtida `PUBLIC_API_BASE` orqali
JavaScript'ga yoziladi. Batafsil [DEPLOY-CF.md](DEPLOY-CF.md) da.

## 1. Space yaratish (bir marta)

1. huggingface.co → **New Space** → SDK: **Gradio** → **Blank** template.
   (ZeroGPU faqat Gradio SDK'da ishlaydi — `sdk: docker` bo'lsa
   "ZeroGPU is only available on Gradio SDK" xatosi chiqadi.)
2. Nom: masalan `auralis-api` → Space id: `<username>/auralis-api`.
3. `server/README.md` dagi frontmatter (`sdk: gradio`, `sdk_version`,
   `app_file: app.py`) aynan shu Space uchun yozilgan — o'zgartirmang.
4. Space build bo'lgach: **Space → Settings → Hardware → ZeroGPU** ni tanlang.
5. **Ma'lumot bazasi.** Hisoblar, tinglash tarixi, yoqtirishlar, qidiruvlar va 90
   kunlik holat yozuvlari **PostgreSQL**'da saqlanadi. `DATABASE_URL` Space'ga
   **Secret** sifatida beriladi (masalan `postgresql://user:pass@host:5432/auralis`).
   Bazaning o'zini siz yaratasiz (Neon, Supabase, Railway — tashqi PostgreSQL kerak);
   server jadvallarni o'zi yaratadi (`server/migrations/`).
   **Space → Settings → Persistent storage** faqat audio keshi va boshqa fayllar
   uchun kerak; hisoblar u yerda emas.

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
| `DATABASE_URL` | **ha** | PostgreSQL manzili (masalan `postgresql://user:pass@host:5432/auralis`) |
| `ALLOWED_ORIGINS` | kerak bo'lsa | ilova domeni (vergul bilan, `https://auralis.vebox.uz` kabi) |
| `TURNSTILE_SECRET` | ixtiyoriy | sessiya berishda Cloudflare Turnstile tekshiruvi |
| `IMGBB_API_KEY` | ixtiyoriy | rasmlarni imgbb.com'ga yuklash uchun kalit; bo'lmasa rasmlar API'da qoladi |
| `DATA_DIR` | ixtiyoriy | fayl papkasi (standart: `/data`, bo'lmasa foydalanuvchi papkasi) |
| `ADMIN_BOOTSTRAP_EMAIL` | ixtiyoriy | dastlabki admin akkauntining email manzili |
| `ADMIN_BOOTSTRAP_TOKEN` | ixtiyoriy | 32–256 belgili bir martalik kalit; **Secret** sifatida saqlang |
| `EXTRACTOR_AUTOUPDATE_HOURS` | ixtiyoriy | oqim ekstraktorini fonda yangilash oralig'i (standart: 8) |

### 2.1 PostgreSQL'ni tayyorlash (bir marta)

1. **Baza yaratish.** Tashqi PostgreSQL xizmati (Neon, Supabase, Railway, o'zingizning
   serveri) — bitta baza, masalan `auralis`. Jadvallarni qo'lda yaratish shart emas:
   server `server/migrations/` dagi fayllarni nom tartibida qo'llaydi va
   `schema_migrations` jadvaliga yozib qo'yadi.
2. **Manzil.** `postgresql://<user>:<password>@<host>:5432/<database>`.
   Space'da bu **`DATABASE_URL`** nomi bilan **Secret** sifatida beriladi.
3. **Xavfsizlik.** Parol Space'ga hech qachon kod orqali emas, faqat Secret sifatida
   kiritiladi. Uni loglarda hech qayerda ko'rsatmaydi.

**Tekshirish:**

```bash
curl https://<username>-auralis-api.hf.space/api/v1/internal/storage
# {"ok": true, "applied_migrations": ["0001_accounts.sql", …], …}
```

**Qo'lda qaytarishni sinash:** bo'sh bazaga yo'naltirib Space'ni restart qiling; logda
migratsiyalar qo'llangani ko'rinadi va `/api/v1/internal/storage` ularni ro'yxatlaydi.

## 3. Deploy

- **Avtomatik:** `main` ga **har bir commit** push qilinsa
  `.github/workflows/deploy-huggingface.yml` ishlaydi — bitta oddiy job:
  clone → `server/` ni to'liq almashtirish (`rsync --delete`) → rasmlarni Git LFS orqali yuborish → **force-push**.
  `server/.gitattributes` JPG fayllarni LFS/Xet storage'ga yo'naltiradi. Actions deploydan oldin `git-lfs` ni o'rnatadi.
  Health-check ham, kutish ham yo'q: build holati Space sahifasining
  o'zida ko'rinadi. Yangi commit kelsa eski deploy bekor qilinadi
  (`cancel-in-progress`) — navbat to'planmaydi.
- **Qo'lda (Actions UI):** Actions → *Deploy server to Hugging Face Space* →
  Run workflow (`space_id` ni o'sha yerda ham berish mumkin).
- **Qo'lda (lokal):** `git-lfs` o'rnatilgan bo'lishi kerak; u server JPG fayllarini Space'ning Xet-backed LFS storage'iga yuboradi.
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

- `ALLOWED_ORIGINS` bo'sh qolsa ham sukut qiymati repo'dagi domenni
  (`https://auralis.vebox.uz`) qamrab oladi (`src/core/config.py`:
  `DEFAULT_ALLOWED_ORIGINS`).
- CORS va origin tekshiruvi **bitta** `OriginPolicy` dan o'qiydi, shuning uchun
  ikkalasi hech qachon bir-biriga zid chiqmaydi.
- Har bir rad javobi `error.origin` va `error.hint` maydonlarini qaytaradi, logda
  esa "origin rejected" yozuvi bo'ladi.
- Startup logida `allowed_origins` ro'yxati ko'rinadi; faqat localhost bo'lsa
  alohida WARNING chiqadi.

Domenni o'zgartirsangiz yulduzcha ishlatish mumkin:

```text
ALLOWED_ORIGINS=https://auralis.vebox.uz,https://ahmadjon09-fd33d.hf.space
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

