# base.vebox.uz uchun Cloudflare Tunnel: amaliy qo‘llanma

> **Ixhtiyoriy bosqich.** Sukut bo‘yicha frontend API’ga to‘g‘ridan-to‘g‘ri
> `https://ahmadjon09-jdsa8d.hf.space` orqali ulanadi. Bu qo‘llanma faqat API’ni
> `base.vebox.uz` custom domeniga o‘tkazmoqchi bo‘lsangiz kerak (shunda build vaqtida
> `PUBLIC_API_BASE=https://base.vebox.uz` ham beriladi).

Maqsad: frontend `https://auralis.vebox.uz` da, API va audio esa
`https://base.vebox.uz` da ishlasin. Cloudflare Worker kerak emas.
Bu qo‘llanma infratuzilmani avtomatik yaratmaydi; quyidagi amallarni o‘z hisobingizda bajarasiz.

## 1. Qaysi variant sizga mos?

| Backend qayerda? | Tunnel qayerda ishlaydi? |
| --- | --- |
| Hugging Face Space’da qoladi | Alohida, doim yoqilgan Linux gateway/VPS’da — A variant |
| O‘zingizning serveringizda | Backend bilan bir host/container ichida — B variant |

**Standart Space ichiga tunnel tokenini qo‘yish yetarli emas.** Spaces tashqariga faqat
80, 443 va 8080 portlarini ochadi. `cloudflared` HTTP/2 rejimida TCP **7844**, QUIC bilan
UDP **7844** talab qiladi. HTTP/2 portni 443 ga o‘zgartirmaydi.

Alohida gateway uchun tashqariga TCP 7844, Space’ga HTTPS 443 va DNS ishlashi kerak.
Kiruvchi 7844 portini internetga ochish kerak emas. Gateway doim ishlashi kerak;
noutbuk uyquga ketsa, unga o‘rnatilgan tunnel ham uziladi. Cloudflare Free rejasi
alohida VPS yoki cheksiz audio trafik bepul bo‘lishini anglatmaydi.

## 2. Cloudflare’da tunnel yarating

1. `vebox.uz` zonasi Cloudflare hisobingizda faol bo‘lsin; domen nameserverlari
   Cloudflare bergan manzillarga yo‘naltirilgan bo‘lishi kerak.
2. Cloudflare One / Zero Trust panelida **Networks → Connectors → Cloudflare Tunnels**
   bo‘limini oching. Ayrim interfeyslarda bu **Networks → Tunnels** deb ko‘rinadi.
3. **Create a tunnel → Cloudflared** ni tanlang.
4. Nom bering: `auralis-base`.
5. O‘rnatish sahifasidagi tunnel tokenini oling. Bu maxfiy kalit: chatga, Git’ga,
   frontend environment’iga yoki skrinshotga qo‘ymang. Quyidagi A yoki B variantdan
   faqat bittasini tanlang.

## A variant: backend Space’da, tunnel alohida gateway’da

### A1. Gateway’da connector’ni ishga tushiring

Quyidagi misol Docker o‘rnatilgan Linux server uchun. Avval Docker ishlashini tekshiring:

```sh
docker version
```

Token uchun faqat root o‘qiy oladigan fayl tayyorlang:

```sh
sudo touch /etc/auralis-tunnel.env
sudo chmod 600 /etc/auralis-tunnel.env
sudoedit /etc/auralis-tunnel.env
```

Muharrirda bitta qator yozing; qiymatni Cloudflare panelidan qo‘ying:

```dotenv
TUNNEL_TOKEN=BU_YERGA_HAQIQIY_TUNNEL_TOKENI
```

Faylni saqlang, keyin connector’ni ishga tushiring:

```sh
sudo docker run -d \
  --name auralis-tunnel \
  --restart unless-stopped \
  --env-file /etc/auralis-tunnel.env \
  cloudflare/cloudflared:latest \
  tunnel --no-autoupdate --protocol http2 run
```

Bu buyruq birinchi o‘rnatish uchun. Shu nomli container allaqachon bo‘lsa, yana yaratmang:
`sudo docker ps -a` bilan holatini tekshiring. Barqaror production muhitida sinovdan
keyin image’ni aniq versiya yoki digest bilan mahkamlash tavsiya etiladi.
Docker boshqaruviga ruxsatli foydalanuvchi container environment’ini ko‘ra oladi;
root/Docker ruxsatlarini cheklang.

Tekshiring:

```sh
sudo docker ps --filter name=auralis-tunnel
sudo docker logs --tail 50 auralis-tunnel
```

Cloudflare panelida tunnel **Healthy** bo‘lishi kerak. Container `running` holatda
bo‘lishi ulanish o‘rnatilganini o‘zi isbotlamaydi. Loglarni ulashishdan oldin token va
ichki manzillar yo‘qligini tekshiring.

### A2. base.vebox.uz ni Space’ga yo‘naltiring

Tunnel ichida **Published application routes / Public Hostnames → Add** ni oching:

| Maydon | Qiymat |
| --- | --- |
| Subdomain | `base` |
| Domain | `vebox.uz` |
| Path | bo‘sh, barcha yo‘llar uchun |
| Service type | `HTTPS` |
| URL | Space’ning haqiqiy app hostname’i, masalan `OWNER-SPACE.hf.space` |

`huggingface.co/spaces/...` repo sahifasini emas, Space’ning **app URL** hostname’ini
ishlating. `OWNER-SPACE.hf.space` faqat namuna; haqiqiy manzilni Space panelidan oling.
URL maydoniga yo‘l yoki `/api` qo‘shmang.

**Additional application settings** ichida:

- **HTTP settings → HTTP Host Header**: aynan o‘sha Space app hostname’i.
- **TLS → Origin Server Name**: aynan o‘sha hostname, `https://` va yo‘lsiz.
- **No TLS Verify**: o‘chiq qolsin. Sertifikat tekshiruvini o‘chirib muammoni yashirmang.

Nega bu kerak? Brauzer `base.vebox.uz` ni so‘raydi, lekin Space router’i o‘z app
hostname’ini kutadi. Host header va TLS nomi gateway’dan origin’ga yuboriladigan
so‘rov uchun belgilanadi. Brauzer to‘g‘ridan-to‘g‘ri Space manzilini ishlatmaydi.

Saqlang. Cloudflare odatda `base` uchun tunnelga yo‘naltirilgan proxied CNAME yaratadi.
Agar `base` uchun eski A/AAAA/CNAME yozuvi bo‘lsa, avval uning kimga xizmat qilayotganini
tekshiring va faqat rejalashtirilgan migratsiya doirasida almashtiring.

Bu variantda **Space ichiga `CLOUDFLARE_TUNNEL_TOKEN` qo‘ymang**. Connector gateway’da.
Space app endpoint’i gateway uchun ochiq bo‘lishi kerak. Private Space uchun qo‘shimcha
upstream autentifikatsiya kerak; bu qo‘llanma uni sozlamaydi. Tunnel Space’ning uyquga
ketishini yoki hisob/tarif cheklovlarini bekor qilmaydi.

## B variant: backend va connector bir hostda

Bu variant faqat host outbound TCP 7844 ga ruxsat berganda ishlaydi.
Repo backend’i token berilsa `cloudflared` ni o‘zi ishga tushiradi va qayta ishga
tushiradi. Alohida Docker connector’ni ham ishga tushirmang.

1. Backend environment’iga **secret** sifatida `CLOUDFLARE_TUNNEL_TOKEN` ni qo‘ying.
2. Ixtiyoriy `CLOUDFLARE_TUNNEL_PROTOCOL=http2` qo‘ying; bu standart qiymat.
3. Backend’ni qayta ishga tushiring.
4. Public hostname’da quyidagilarni belgilang:

| Maydon | Qiymat |
| --- | --- |
| Hostname | `base.vebox.uz` |
| Service type | `HTTP` |
| URL | `127.0.0.1:7860` |

`7860` o‘rnida backend’ning haqiqiy `PORT` qiymati bo‘lishi kerak. `127.0.0.1` faqat
connector va API bir tarmoq namespace’ida bo‘lsa to‘g‘ri; alohida container’dagi API
uchun uning Docker tarmog‘idagi service manzilidan foydalaning.

## 3. Backend va frontend sozlamalari

Backend environment’ida, ikkala variant uchun:

```dotenv
PUBLIC_API_ORIGIN=https://base.vebox.uz
PUBLIC_SITE_URL=https://auralis.vebox.uz
ALLOWED_ORIGINS=https://auralis.vebox.uz,https://auralis-client.pages.dev,https://*.auralis-client.pages.dev
```

Mavjud `SESSION_SECRET` va boshqa backend secret’larini saqlab qoling.
Yuqoridagi public URL’lar maxfiy token emas. Public sahifa/OG manzillari va CORS
shu domenlarga mos bo‘lishi kerak.

Frontend build environment’ida:

```dotenv
PUBLIC_API_BASE=https://base.vebox.uz
PUBLIC_SITE_URL=https://auralis.vebox.uz
```

- Cloudflare Pages dashboard build ishlatsa: **Settings → Variables and Secrets**.
- Ushbu repo GitHub Actions orqali deploy qilsa: repo **Settings → Secrets and variables →
  Actions → Variables** ichiga yuqoridagi ikkita public qiymatni qo‘ying.
- Build: `npm run build`; root: `client`; output: `dist/client`.
- Production’da `LOCAL_API_PROXY=1` qo‘ymang.
- Qiymatlar build vaqtida yoziladi. O‘zgartirgandan keyin frontend’ni qayta deploy qiling.
- API orqali kiruvchi social botlar uchun majburiy Cloudflare Access login sahifasi yoki
  interaktiv challenge qo‘ymang; aks holda OG preview va audio so‘rovlari ishlamasligi mumkin.

Birinchi tekshiruvda `base.vebox.uz` uchun keng **Cache Everything** qoidasini yoqmang.
Avval barcha API trafikni cache’dan bypass qilish xavfsizroq. Keyin faqat public artwork,
OG va katalog javoblari uchun server cache header’lariga hurmat qiladigan qoidalarni
qo‘shing. Auth, session, shaxsiy ma’lumot, signed stream va mutatsiyalarni cache qilmang.

## 4. Ishlayotganini tekshirish

```sh
curl -i https://base.vebox.uz/api/v1/healthz
curl -o /tmp/auralis-og.png -w '%{http_code}\n' \
  'https://base.vebox.uz/api/v1/og.png?kind=site'
curl -i -X OPTIONS https://base.vebox.uz/api/v1/session \
  -H 'Origin: https://auralis.vebox.uz' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: content-type'
```

Kutiladigan natija:

- Health endpoint: `200` va JSON, hosting login sahifasi emas.
- OG endpoint: `200`, `/tmp/auralis-og.png` haqiqiy 1200×630 PNG.
- Preflight: muvaffaqiyatli javob va to‘g‘ri `Access-Control-Allow-Origin`.
- Frontend’da qo‘shiq qo‘ying, boshqa sahifaga o‘ting, keyin trek ichida seek qiling.
  DevTools → Network’da API/audio `base.vebox.uz` ga ketishini tekshiring.
- Haqiqiy signed stream URL’iga `Range: bytes=0-1023` bilan so‘rov yuborilganda
  byte-range qo‘llaydigan tayyor audio uchun `206` va `Content-Range` qaytishi kerak.
  Signed URL’ni chat yoki Git’ga qo‘ymang.
- Share tugmasidan olingan trek havolasini messenjerda sinang. Preview cache’i eski
  kartani saqlab qolishi mumkin; avval `/share/...` HTML va OG PNG javoblarini tekshiring.

## 5. Tezkor diagnostika

| Alomat | Tekshiriladigan joy |
| --- | --- |
| Tunnel `Inactive` / 1033 | connector, token, outbound TCP 7844, DNS, gateway uyqusi |
| Tunnel `Healthy`, lekin 502 | origin hostname/port, Space uyg‘oqmi, Host header va TLS nomi |
| Hosting 404 yoki boshqa app | app hostname’i va HTTP Host Header bir xilmi |
| `curl` ishlaydi, brauzer ishlamaydi | backend `ALLOWED_ORIGINS`, frontend build URL’i, CSP |
| API HTML/login qaytaradi | Cloudflare Access yoki origin privacy/auth sozlamasi |
| Audio ishlaydi, seek ishlamaydi | Range/Content-Range javoblari va noto‘g‘ri cache qoidalari |

Token oshkor bo‘lsa, Cloudflare panelida uni rotate qiling, gateway secret faylini
(yoki B variantda backend secret’ini) yangilang va connector’ni yangi token bilan
qayta yarating/ishga tushiring. Docker `restart` eski container environment’ini
yangilamaydi: yangi env-file qiymati uchun container’ni rejalashtirilgan tarzda qayta
yaratish kerak; shu paytda qisqa uzilish bo‘ladi.

## Rasmiy manbalar

- [Spaces networking](https://huggingface.co/docs/hub/spaces-overview#networking)
- [Cloudflare Tunnel firewall va portlar](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/)
- [Origin Host va TLS parametrlari](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/cloudflared-parameters/origin-parameters/)

Umumiy deploy sozlamalari: [DEPLOY-CF.md](DEPLOY-CF.md), [DEPLOY-HF.md](DEPLOY-HF.md).
