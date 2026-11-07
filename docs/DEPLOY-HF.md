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
  `.github/workflows/deploy-huggingface.yml` ishlaydi — `server/` Space'ga
  to'liq almashtirilib (rsync --delete) **force-push** qilinadi, shuning
  uchun har commitda Space yangidan build bo'ladi. Health check ko'pi
  bilan **20 marta** (build/runtime xatosi bo'lsa darrov to'xtaydi):
  `pytest` → rsync → force-push → `/api/v1/healthz` ni ko'pi bilan 20 marta
  tekshiradi (~5 daqiqa). Eski deploy yarmida qolsa, yangisi uni bekor qiladi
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
