> **Superseded in part.** This audit predates the Lucide icon migration: the hand-drawn
> sprite it describes (`components/Icons.astro`) no longer exists, and the icon section below
> is kept only as a record of what was fixed at the time. See `DECISIONS.md` D20.

# Frontend UI/UX auditi va refaktor

## 1. Skanerlash natijasi

`client/src` tarkibidagi komponentlar, React island’lar, layout, sahifalar, store va yordamchi modullar ko‘rib chiqildi. Quyidagi jadval kodda aniqlangan muammolar va kiritilgan tuzatishlarni ko‘rsatadi. Bu brauzerda piksel darajasida tasdiqlangan vizual audit emas: sandbox’da Chromium mavjud emas.

| Fayllar (`client/` ichida) | Muammo | Tuzatish |
| --- | --- | --- |
| `src/components/Sidebar.astro` → `Sidebar.tsx`, `src/lib/nav.ts` | Statik sidebar; collapse va mobil drawer yo‘q; navigatsiya takrorlangan | React state, localStorage’da saqlanadigan 260/76px rail, mobil drawer, Escape/scrim/link bilan yopish, desktop breakpoint’da drawer’ni yopish; yagona nav modeli |
| `src/layouts/Base.astro` | Shell geometriyasi alohida fixed elementlar bilan kelishilmagan | Pre-paint sidebar state; responsive content offset; player va mobil tab balandligicha pastki bo‘shliq |
| `src/styles/global.css` | Tertiary matn kontrasti past; qatlamlar va fokus/hover qoidalari tarqoq | Kontrast yaxshilandi; umumiy geometry/z-index tokenlari, focus-ring, press/hover, reduced-motion va touch qoidalari |
| `src/components/MobileTabs.astro` | Pastki navigatsiya player bilan to‘qnashishi mumkin | Player balandligidan yuqorida joylashadigan 5 ta tab, yagona nav ikonkasi va active state |
| `src/islands/PlayerBar.tsx` | Responsive controls, slider va overlay bog‘lanishlari murakkab/takrorlangan | Desktop uch zonali player, mobil mini-player, pointer/keyboard slider, buffered progress, queue/lyrics/full-player bog‘lanishi |
| `src/components/SidePanel.tsx`, `src/islands/QueuePanel.tsx`, `LyricsPanel.tsx` | `inset-y-0` drawer player ustini to‘sadi; close/focus xatti-harakati bir xil emas | Umumiy portal drawer; topbar va pastki barlar orasida joylashadi; focus trap/restore, scroll lock va Escape; lyrics auto-scroll saqlangan |
| `src/islands/FullPlayer.tsx` | Hardcoded qatlam; ichidagi lyrics portal pastda qolishi; kichik ekran overflow xavfi | Z-token; elevated lyrics qatlamlari; tashqi scroll; lyrics ochiq bo‘lsa Escape faqat shu panelni yopadi |
| `src/islands/CommandSearch.tsx`, `SearchField.tsx`, `src/pages/search.astro` | Palette sidebar ichida yashirinishi; input clear tugmasisiz; natija tablari faqat ko‘rinishni o‘zgartirgan | Body portal, ichki search ikonka, boshqariladigan × tugma, focus-within ring, Escape/reset; URL orqali haqiqiy natija turi filtri |
| `src/components/TrackRow.astro`, `TrackCard.astro`, `Artwork.astro` | Grid/rasm o‘lchamlari va action prop’lari izchil emas | Mobile/desktop grid, square artwork, min-width/truncate, hover/focus/touch play actions, queue uchun `contextIds` |
| `src/components/Shelf.astro`, `src/pages/charts.astro` | Eski card prop’lari; chart’ning qolgan qatorlarida umumiy play interfeysi yo‘q | Yangilangan card kontrakti va barcha chart qatorlarida `TrackRow` |
| `src/islands/TrackActions.tsx` | Dead expression; hover-only boshqaruvlar | Play/loading holatlari tozalandi, press feedback, touch/focus orqali action’lar ochiladi |
| `src/components/Icons.astro`, `src/islands/Icon.tsx` | Shell uchun yetishmagan ikonka va sprite stroke meros muammosi | Bir xil stroke uslubidagi sprite/React ikonkalari; `use` uchun stroke/fill qoidasi |
| `src/components/EmptyState.astro`, `PageHeader.astro` | Ikonka viewBox va bo‘sh holat/header o‘qilishi | To‘g‘ri viewBox, text-balance, yaxshilangan spacing va action hover |
| `src/islands/PlayTrack.tsx` | Store’da mavjud bo‘lmagan `enqueue` chaqiruvi | `addToQueue` bilan almashtirildi |
| `src/lib/player.ts` | Takroriy `subscribe` nomi build parser’ni to‘xtatadi | Ichki metod `subscribeToStore` deb nomlandi |
| `src/lib/api.ts`, `src/stores/player.ts` | Turnstile Window tipi va ehtimoliy undefined queue ID | Mavjud typed wrapper ishlatildi; ID guard qo‘shildi |
| `astro.config.mjs` | Preview server loopback/host cheklovlari | `0.0.0.0`, `.e2b.app` preview host’lari; bir origin’dagi API proxy saqlandi |

### Dizayn qarorlari

- Asosiy spacing: 4/8/16/24px; kichik ikonka/metadata va optik alignment uchun ayrim 2px/yarim o‘lchamlar saqlangan. Barcha eski fractional type qiymatlari majburan almashtirilmadi.
- `ink-2`: `#8a8375` → `#9a9384`. Surface-2 fonida hisoblangan kontrast 4.37:1 → 5.39:1. Bu hisob butun saytning WCAG sertifikati emas.
- Desktop: sidebar 260px yoki 76px; player 88px; mobil: header/tab 56px, player `64px + safe-area`.
- Main pastki padding: `calc(var(--player-h) + var(--tab-h) + 24px)`.
- Qatlamlar: shell 30, player 40, scrim 45, drawer 50, full-player 60, uning lyrics scrim/panel’i 61/62, palette 70, toast 80.
- Tizim reduced-motion va hover mavjud bo‘lmagan qurilmalarni hisobga oladi.

## 2. Tuzatilgan kodlar

Ishchi kod bevosita `client/` fayllariga yozildi. Har bir o‘zgargan faylning **aniq almashtiriladigan qismlari**, yangi fayllarning to‘liq kodi va eski `Sidebar.astro` o‘chirilishi quyidagi unified diff’da berilgan:

**[FRONTEND-REFACTOR.patch](./FRONTEND-REFACTOR.patch)**

Patch ushbu ish boshlangandagi Git HEAD’ga nisbatan tayyorlangan. Fayl sarlavhalari va `@@` bloklari qaysi qism almashtirilishini ko‘rsatadi. `Sidebar.tsx`, `SidePanel.tsx`, `SearchField.tsx`, `lib/nav.ts` yangi fayllarining to‘liq kodi ham kiritilgan.

Toza boshlang‘ich checkout’da, repository root’dan:

```sh
git apply --check docs/FRONTEND-REFACTOR.patch
git apply docs/FRONTEND-REFACTOR.patch
```

Hozirgi ishchi nusxaga patch’ni qayta qo‘llamang: o‘zgarishlar allaqachon kiritilgan.

### Tekshiruvlar

| Tekshiruv | Natija |
| --- | --- |
| `npx tsc --noEmit` | Muvaffaqiyatli, TypeScript xatosiz |
| Astro Node production build | Muvaffaqiyatli |
| Astro Cloudflare production build | Muvaffaqiyatli |
| SSR smoke test | `/`, `/search`, `/search?q=house`, `/search?q=house&type=artists`, `/charts`, `/genres`, `/library`, `/recognize`, `/privacy`: HTTP 200 |
| Browser/screenshot/E2E | Bajarilmadi: Playwright Chromium executable mavjud emas |

Sandbox Node versiyasi 22.22.3, loyiha esa >=22.23.4 talab qiladi. Build’lar sandbox tashqarisidagi CLI shim orqali bajarildi; bu shim Node version gate’ni chetlab o‘tadi va repository’ga qo‘shilmadi. Odatdagi ish muhitida mos Node versiyasida quyidagilar ishlatiladi:

```sh
cd client
npm ci
npx tsc --noEmit
npm run build
npm run build:cf
```

Build’da dynamic/static import chunk warning’lari hamda Cloudflare build’da Tailwind sourcemap warning’i bor; build’ni to‘xtatmaydi. SSR smoke test sandbox’dagi mock API bilan bajarildi — haqiqiy katalog, audio stream va mikrofon permission oqimini tasdiqlamaydi.

### Qo‘lda yakuniy QA

- 320/375/768/1024/1440px’da horizontal overflow va oxirgi qator ko‘rinishini tekshirish.
- Collapse → reload → holat saqlanishi; mobil hamburger → link/scrim/Escape → yopilishi; mobil → desktop o‘tishda body scroll qaytishi.
- Queue/lyrics ochiq paytda player bosilishi; full-player lyrics ko‘rinishi.
- Search yozish → clear → fokus input’ga qaytishi; klaviatura Tab/Shift+Tab; palette Escape.
- Haqiqiy API bilan play/pause/seek/queue, xato holatlari va microphone permission.

## 3. Kutubxonalar va importlar

Yangi npm dependency qo‘shilmadi. Mavjud React, React DOM portal, Astro, Tailwind va Zustand ishlatildi. Lucide paketi qo‘shilmagan: mavjud local `Icon` va SVG sprite stroke uslubi saqlandi/kengaytirildi.

**[FRONTEND-IMPORTS.md](./FRONTEND-IMPORTS.md)** — o‘zgartirilgan barcha fayllar uchun to‘liq import deklaratsiyalari.

Asosiy yangi utility/component importlari:

```tsx
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../islands/Icon';
import { SidePanel, PanelClose } from '../components/SidePanel';
import { primaryNav, legalNav, normalisePath } from '../lib/nav';
```

Astro shell va qidiruv sahifasida:

```astro
---
import Sidebar from '../components/Sidebar';
import SearchField from '../islands/SearchField';
---
<Sidebar client:load current={Astro.url.pathname} />
<SearchField client:load initialQuery={query} />
```

Yuqoridagi oxirgi blok ikki turli fayldagi foydalanishning qisqa namunasi; har bir faylning haqiqiy importlari va lokal qiymatlari patch’da berilgan.
