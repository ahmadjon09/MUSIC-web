# DEPLOY — Hugging Face Space (faqat server)

Faqat `server/` deploy qilinadi. Frontend Cloudflare Pages'da Worker'larsiz turadi.
Brauzer API'ga sukut bo'yicha to'g'ridan-to'g'ri `https://ahmadjon09-jdsa8d.hf.space`
manziliga murojaat qiladi. Custom domen (`https://base.vebox.uz`) ishlatish ixtiyoriy.

**Tarmoq cheklovi:** standart Spaces faqat 80, 443 va 8080 chiqish portlariga ruxsat beradi;
Cloudflare Tunnel HTTP/2 bilan ham TCP 7844 talab qiladi. Shuning uchun Space ichidagi
`cloudflared` orqali bepul custom-domain ulanishi ishlaydi deb bo'lmaydi. Tokenni qo'shish
bu cheklovni bekor qilmaydi. Tunnel uchun ruxsatli boshqa host/gateway yoki hostingning
custom-domain imkoniyati kerak. Variantlar va rasmiy manbalar [DEPLOY-CF.md](DEPLOY-CF.md) da.

Tunnel va alohida gateway sozlash: [TUNNEL-UZ.md](TUNNEL-UZ.md).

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
| Variable | `HF_SPACE_ID` | `ahmadjon09/jdsa8d` (host: `ahmadjon09-jdsa8d.hf.space`) |

Space'ning o'zida (**Space → Settings → Variables and secrets**) server
sozlamalarini kiriting:

| Nom | Kerakmi | Ma'nosi |
| --- | --- | --- |
| `SESSION_SECRET` | **ha** | sessiya tokenlari va oqim havolalarini imzolash kaliti |
| `DB_URL` | **ha** | PostgreSQL ulanish satri (`postgresql://...` yoki `postgres://...`); `DATABASE_URL` ham ishlaydi |
| `IMGBB_API_KEY` | **ha** | profil rasmi, playlist muqovasi va DM rasmlari uchun ImgBB kaliti |
| `CLOUDFLARE_TUNNEL_TOKEN` | faqat ruxsatli hostda | outbound 7844 talab qiladigan tunnel tokeni; standart Spaces uchun yechim emas |
| `PUBLIC_SITE_URL` | ixtiyoriy | frontend kanonik manzili (standart: `https://auralis.vebox.uz`) |
| `ALLOWED_ORIGINS` | kerak bo'lsa | ilova domeni (vergul bilan, `https://*.auralis-client.pages.dev` kabi yulduzcha mumkin) |
| `TURNSTILE_SECRET` | ixtiyoriy | sessiya berishda Cloudflare Turnstile tekshiruvi |
| `DATA_DIR` | ixtiyoriy | ma'lumotlar papkasi (standart: `/data`, bo'lmasa foydalanuvchi papkasi) |
| `DATABASE_PATH` | ixtiyoriy | bazaning to'liq yo'li; berilsa `DATA_DIR` e'tiborsiz qoladi |
| `ADMIN_BOOTSTRAP_EMAIL` | ixtiyoriy | dastlabki admin akkauntining email manzili |
| `ADMIN_BOOTSTRAP_TOKEN` | ixtiyoriy | 32–256 belgili bir martalik kalit; **Secret** sifatida saqlang |
| `EXTRACTOR_AUTOUPDATE_HOURS` | ixtiyoriy | oqim ekstraktorini fonda yangilash oralig'i (standart: 8) |

### 2.1 Cloudflare D1 — hisoblar va holat sahifasining zaxira nusxasi (tavsiya etiladi)

Space'ning diski har doim ham saqlanib qolmaydi: rebuild, uyqudan uyg'onish yoki
bepul reja cheklovi tufayli `/data` bo'sh boshlanishi mumkin. Shu holatda hisoblar,
yoqtirishlar, tarix va 90 kunlik uptime yozuvi yo'qolmasligi uchun server ularning
**doimiy nusxasini** Cloudflare D1'ga yozadi va ishga tushganda o'zi qaytarib oladi.
Nusxa bo'lmasa ham hammasi ishlaydi (xususiyat shunchaki o'chiq qoladi).

1. **Baza yaratish.** Cloudflare dashboard → **Storage & Databases → D1** →
   *Create database*, nomi masalan `auralis`. `database_id` ni yozib oling.
2. **`account_id`.** *Workers & Pages* sahifasining o'ng tomonida (yoki URL'da
   `dash.cloudflare.com/<account_id>/…`) turadi.
3. **Token.** *My Profile → API Tokens → Create Token → Custom token*:
   - Permissions: **Account → D1 → Edit** (o'qish va yozish uchun bittasi yetadi);
   - Account resources: o'sha account.
   Bu token faqat D1'ga tegadi — Worker yoki DNS'ga emas.
4. Space'da (**Settings → Variables and secrets**) quyidagilarni kiriting:

   | Nom | Kerakmi | Ma'nosi |
   | --- | --- | --- |
   | `D1_ACCOUNT_ID` | ha (yoqish uchun) | Cloudflare account id |
   | `D1_DATABASE_ID` | ha (yoqish uchun) | D1 bazaning id'si |
   | `D1_API_TOKEN` | ha (yoqish uchun) | `D1 Edit` ruxsatli token |
   | `D1_SYNC_INTERVAL_SECONDS` | ixtiyoriy | navbatni bo'shatish oralig'i (standart: 12) |
   | `D1_RESTORE_ON_BOOT` | ixtiyoriy | ishga tushganda nusxadan qaytarish (standart: `true`) |
   | `D1_RESTORE_TIMEOUT_SECONDS` | ixtiyoriy | qaytarishga sarflanadigan eng ko'p vaqt (standart: 45) |

   Uchtasi ham bo'sh bo'lsa, nusxa o'chiq: server faqat lokal SQLite bilan ishlaydi
   (avvalgidek) va `/api/v1/internal/durable` `{"enabled": false}` qaytaradi.
5. **Jadvallar o'zi yaratiladi.** Birinchi yozishda server
   `acct_*`, `status_*`, `mirror_state`, `mirror_outbox` jadvallarini yaratadi
   (`server/src/services/mirror_schema.py`). Qo'lda SQL ishlatish shart emas.

**Nima ko'chadi:** hisob (email, parol xeshi, avatar urug'i), kirish tokenlarining
xeshlari, yoqtirishlar, tinglash tarixi, qidiruvlar, profil rasmi (512px kvadrat
base64 holda) va 90 kunlik holat yozuvi (xom namunalar 48 soat, kunlik jamlanma,
insidentlar). **Nima ko'chmaydi:** audio kesh, muqovalar, sessiya kaliti.

**Tekshirish:**

```bash
curl -H "Authorization: Bearer $INTERNAL_METRICS_TOKEN" \
  https://<space>/api/v1/internal/durable
# {"enabled":true,"pending":0,"restored":{"users":12,"likes":340},"last_error":null,…}
```

`pending` doim o'sib borsa: token noto'g'ri (`last_error: d1_denied`), baza id'si
xato (`d1_not_found`) yoki tarmoq yopiq (`d1_unreachable`). Navbat yo'qolmaydi —
aloqa tiklanganda o'zi bo'shaydi.

**Qo'lda qaytarishni sinash:** D1'dagi `acct_user` jadvalini bo'shatib (yoki yangi
bo'sh bazaga uchta o'zgaruvchini ko'rsatib) Space'ni restart qiling; logda
`durable copy ready` va `/api/v1/internal/durable` da `restored` ko'rinadi.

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
curl https://ahmadjon09-jdsa8d.hf.space/api/v1/healthz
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

- `ALLOWED_ORIGINS` bo'sh qolsa ham sukut qiymati `https://auralis.vebox.uz`,
  `https://auralis-client.pages.dev`, `https://*.auralis-client.pages.dev` va
  `https://ahmadjon09-jdsa8d.hf.space` manzillarini qamrab oladi
  (`src/core/config.py`: `DEFAULT_ALLOWED_ORIGINS`).
- CORS va origin tekshiruvi **bitta** `OriginPolicy` dan o'qiydi, shuning uchun
  ikkalasi hech qachon bir-biriga zid chiqmaydi.
- Har bir rad javobi `error.origin` va `error.hint` maydonlarini qaytaradi, logda
  esa "origin rejected" yozuvi bo'ladi.
- Startup logida `allowed_origins` ro'yxati ko'rinadi; faqat localhost bo'lsa
  alohida WARNING chiqadi.

Domenni o'zgartirsangiz (yoki preview domenlar uchun) yulduzcha
ishlatish mumkin:

```text
ALLOWED_ORIGINS=https://auralis.vebox.uz,https://*.auralis-client.pages.dev,https://ahmadjon09-jdsa8d.hf.space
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

