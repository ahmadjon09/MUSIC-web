'use client';

import { useEffect, useState } from 'react';

type Language = 'uz' | 'ru' | 'en';

const LANGS: Language[] = ['uz', 'ru', 'en'];

const LABELS: Record<Language, string> = {
  uz: 'O‘zbekcha',
  ru: 'Русский',
  en: 'English',
};

type Copy = {
  langLabel: string;
  eyebrow: string;
  title: string;
  body: string;
  cta: string;
  footer: string;
};

const CONTENT: Record<Language, Copy> = {
  uz: {
    langLabel: 'Til',
    eyebrow: 'Qisqa tanaffus',
    title: 'Sayt vaqtincha to‘xtatildi',
    body: 'Biz bilan tinglaganingiz uchun katta rahmat. KYUM veb-sayti bo‘yicha ishlarimizni vaqtincha to‘xtatdik — endi hamma narsani qayta o‘ylab chiqyapmiz, taqi qaytganimizda sizga yanada yaxshiroq xizmat taklif qilamiz.',
    cta: 'Tez orada qaytamiz — bu safar ilova (app) ko‘rinishida.',
    footer: 'Kutib qoling — KYUM jamoasi',
  },
  ru: {
    langLabel: 'Язык',
    eyebrow: 'Небольшая пауза',
    title: 'Сайт временно приостановлен',
    body: 'Большое спасибо, что слушали с нами. Мы временно приостановили работу сайта KYUM — теперь переосмысляем всё, чтобы при возвращении предложить вам сервис ещё лучше.',
    cta: 'Скоро вернёмся — на этот раз в виде приложения.',
    footer: 'Оставайтесь с нами — команда KYUM',
  },
  en: {
    langLabel: 'Language',
    eyebrow: 'A short pause',
    title: 'The site is on hold — for now',
    body: "Thank you for listening with us. We have temporarily paused work on the KYUM website — we're rethinking everything so that, when we return, we can offer you something better.",
    cta: "We'll be back soon — this time as a mobile app.",
    footer: 'Stay tuned — the KYUM team',
  },
};

const STORAGE_KEY = 'auralis.locale.v1';

function detectLanguage(): Language {
  if (typeof window === 'undefined') return 'uz';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { language?: string };
      if (parsed?.language && (LANGS as string[]).includes(parsed.language)) {
        return parsed.language as Language;
      }
    }
    const nav = window.navigator?.language?.slice(0, 2).toLowerCase();
    if (nav && (LANGS as string[]).includes(nav)) return nav as Language;
  } catch {
    /* Storage or parsing blocked: fall through to the default. */
  }
  return 'uz';
}

/**
 * A self-contained "we're taking a pause" notice shown on the landing page while the
 * site is on hold. It is intentionally outside the app shell: no data layer, no router,
 * just a sincere message in three languages with a small language switch. The copy lives
 * here (not in the i18n catalogs) because it is one-off prose for a closed chapter.
 */
export function PauseNotice() {
  const [lang, setLang] = useState<Language>('uz');

  useEffect(() => {
    setLang(detectLanguage());
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ language: lang, interests: [] }));
    } catch {
      /* Private browsing: the choice simply won't persist. */
    }
  }, [lang]);

  const c = CONTENT[lang];

  return (
    <div lang={lang} className="kyum-pause">
      <div className="kyum-pause__glow kyum-pause__glow--a" aria-hidden />
      <div className="kyum-pause__glow kyum-pause__glow--b" aria-hidden />

      <main className="kyum-pause__inner">
        <section className="kyum-pause__card" role="status" aria-live="polite">
          <div className="kyum-pause__mark" aria-hidden>
            <span className="kyum-pause__eq">
              <i />
              <i />
              <i />
              <i />
              <i />
            </span>
          </div>

          <p className="kyum-pause__eyebrow">{c.eyebrow}</p>
          <h1 className="kyum-pause__title">{c.title}</h1>
          <p className="kyum-pause__body">{c.body}</p>

          <p className="kyum-pause__cta">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden>
              <path
                d="M12 3l1.8 4.9L18.7 9.7 13.8 11.5 12 16.4 10.2 11.5 5.3 9.7 10.2 7.9 12 3z"
                fill="currentColor"
              />
              <path
                d="M18.5 14.5l.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8.8-2.1z"
                fill="currentColor"
                opacity="0.7"
              />
            </svg>
            {c.cta}
          </p>

          <div className="kyum-pause__divider" />
          <p className="kyum-pause__footer">{c.footer}</p>
        </section>

        <nav className="kyum-pause__lang" aria-label={c.langLabel}>
          {LANGS.map((l) => (
            <button
              key={l}
              type="button"
              onClick={() => setLang(l)}
              aria-pressed={l === lang}
              className={`kyum-pause__lang-btn${l === lang ? ' is-active' : ''}`}
            >
              {LABELS[l]}
            </button>
          ))}
        </nav>
      </main>

      <style>{STYLES}</style>
    </div>
  );
}

const STYLES = `
.kyum-pause {
  position: fixed;
  inset: 0;
  overflow-y: auto;
  -webkit-user-select: text;
  user-select: text;
  color: var(--c-ink0);
  background:
    radial-gradient(120% 80% at 50% -12%, var(--c-accent-soft), transparent 60%),
    radial-gradient(95% 65% at 88% 112%, rgba(232, 163, 61, 0.12), transparent 55%),
    var(--c-bg);
  -webkit-tap-highlight-color: transparent;
}

.kyum-pause__glow {
  position: fixed;
  border-radius: 999px;
  filter: blur(70px);
  opacity: 0.5;
  pointer-events: none;
  will-change: transform;
}
.kyum-pause__glow--a {
  width: 46vmax;
  height: 46vmax;
  top: -18vmax;
  left: -10vmax;
  background: var(--c-accent-soft);
  animation: kyum-drift-a 18s var(--ease-out) infinite alternate;
}
.kyum-pause__glow--b {
  width: 38vmax;
  height: 38vmax;
  right: -12vmax;
  bottom: -14vmax;
  background: rgba(232, 163, 61, 0.16);
  animation: kyum-drift-b 22s var(--ease-out) infinite alternate;
}

.kyum-pause__inner {
  position: relative;
  z-index: 1;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 22px;
  padding: calc(28px + var(--sat)) calc(20px + var(--sal)) calc(28px + var(--sab));
}

.kyum-pause__card {
  width: 100%;
  max-width: 540px;
  box-sizing: border-box;
  padding: clamp(26px, 5vw, 44px);
  text-align: center;
  background: var(--c-s1);
  border: 1px solid var(--c-line);
  border-radius: var(--radius-2xl);
  box-shadow: var(--sh3);
  animation: kyum-rise 0.5s var(--ease-out) both;
}

.kyum-pause__mark {
  display: inline-grid;
  place-items: center;
  width: 72px;
  height: 72px;
  margin-bottom: 22px;
  border-radius: 22px;
  background: linear-gradient(160deg, var(--c-accent-soft), transparent);
  border: 1px solid var(--c-line-strong);
}
.kyum-pause__eq {
  display: flex;
  align-items: flex-end;
  gap: 5px;
  height: 34px;
}
.kyum-pause__eq i {
  width: 6px;
  height: 100%;
  border-radius: 99px;
  background: linear-gradient(180deg, #f0b65a, #e8a33d);
  transform-origin: bottom;
  animation: kyum-eq 1.5s var(--ease-out) infinite;
}
.kyum-pause__eq i:nth-child(1) { animation-delay: 0s; }
.kyum-pause__eq i:nth-child(2) { animation-delay: 0.18s; }
.kyum-pause__eq i:nth-child(3) { animation-delay: 0.36s; }
.kyum-pause__eq i:nth-child(4) { animation-delay: 0.12s; }
.kyum-pause__eq i:nth-child(5) { animation-delay: 0.30s; }

.kyum-pause__eyebrow {
  margin: 0 0 10px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--c-accent-text);
}

.kyum-pause__title {
  margin: 0 0 16px;
  font-size: clamp(26px, 6vw, 38px);
  line-height: 1.15;
  font-weight: 700;
  letter-spacing: -0.01em;
  text-wrap: balance;
  color: var(--c-ink0);
}

.kyum-pause__body {
  margin: 0 auto;
  max-width: 44ch;
  font-size: clamp(15px, 2.6vw, 17px);
  line-height: 1.65;
  color: var(--c-ink1);
  text-wrap: pretty;
}

.kyum-pause__cta {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin: 22px auto 0;
  padding: 12px 18px;
  max-width: 44ch;
  border-radius: var(--radius-lg);
  background: var(--c-accent-soft);
  color: var(--c-accent-text);
  font-size: clamp(14px, 2.4vw, 16px);
  font-weight: 600;
  text-wrap: pretty;
}

.kyum-pause__divider {
  height: 1px;
  margin: 26px auto 16px;
  max-width: 220px;
  background: var(--c-line);
}

.kyum-pause__footer {
  margin: 0;
  font-size: 14px;
  color: var(--c-ink2);
}

.kyum-pause__lang {
  display: inline-flex;
  padding: 4px;
  gap: 4px;
  border-radius: 999px;
  background: var(--c-s1);
  border: 1px solid var(--c-line);
  box-shadow: var(--sh2);
}
.kyum-pause__lang-btn {
  min-height: 40px;
  padding: 0 18px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--c-ink1);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s var(--ease-out), color 0.15s var(--ease-out);
}
.kyum-pause__lang-btn:hover {
  color: var(--c-ink0);
}
.kyum-pause__lang-btn.is-active {
  background: var(--c-accent);
  color: var(--c-accent-ink);
}
.kyum-pause__lang-btn:focus-visible {
  outline: 2px solid var(--c-focus);
  outline-offset: 2px;
}

@keyframes kyum-eq {
  0%, 100% { transform: scaleY(0.32); }
  50% { transform: scaleY(1); }
}
@keyframes kyum-rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@keyframes kyum-drift-a {
  from { transform: translate3d(0, 0, 0); }
  to { transform: translate3d(6vmax, 4vmax, 0); }
}
@keyframes kyum-drift-b {
  from { transform: translate3d(0, 0, 0); }
  to { transform: translate3d(-5vmax, -4vmax, 0); }
}

@media (prefers-reduced-motion: reduce) {
  .kyum-pause__eq i { animation: none; transform: scaleY(0.6); }
  .kyum-pause__glow { animation: none; }
  .kyum-pause__card { animation: none; }
}
`;
