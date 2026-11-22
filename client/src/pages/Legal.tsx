import { t } from '../lib/i18n';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { DetailBar } from '../ui/DetailBar';
import { usePageTitle } from '../ui/Page';

const UPDATED = 'November 2026';
const LINKS: readonly (readonly [string, string])[] = [['/about', 'About'], ['/privacy', 'Privacy'], ['/terms', 'Terms'], ['/dmca', 'Copyright'], ['/status', 'Status']];

function Page({ title, children }: { title: string; children: ReactNode }) {
  usePageTitle(title);
  return (
    <div>
      <DetailBar title={title} fallback="/profile" />
      <article className="selectable mx-auto max-w-[68ch] px-4 pb-8 pt-2">
        <h1 className="text-[30px] font-bold leading-tight tracking-tight">{title}</h1>
        <p className="mt-1 text-[13px] text-ink-2">{t("Last updated")}{' '}{t(UPDATED)}</p>
        <div className="mt-5 space-y-5 text-[15.5px] leading-relaxed text-ink-1 [&_h2]:mb-1.5 [&_h2]:text-[18px] [&_h2]:font-bold [&_h2]:text-ink-0 [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1 [&_a]:font-semibold [&_a]:text-accent-text [&_a]:underline-offset-2 hover:[&_a]:underline">{children}</div>
        <nav aria-label={t("Legal")} className="mt-8 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-4 text-[14px]">
          {LINKS.map(([to, label]) => (
            <Link key={to} to={to} className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold text-ink-1 hover:text-ink-0">
              {t(label)}
            </Link>
          ))}
        </nav>
      </article>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h2>{title}</h2>
    {children}
  </section>
);

export function About() {
  return (
    <Page title={t("About")}>
      <p className="text-[18px] text-ink-0">{t("Auralis is a player, not a platform. Listening to a song should not mean installing something, or sitting through an advertisement for a product you already decided not to buy.")}</p>
      <Section title={t("What it does")}>
        <ul>
          <li>{t("Search millions of tracks and play them in a fast, installable app.")}</li>
          <li>{t("Hold your phone up to music and find out what it is.")}</li>
          <li>{t("Build playlists on your device, and get recommendations drawn from what you actually listen to.")}</li>
          <li>{t("Create an account with just an email and a password to keep your library in step across devices.")}</li>
        </ul>
      </Section>
      <Section title={t("Honest limits")}>
        <p>{t("Auralis streams music; it does not host a catalogue of its own and does not offer downloads. Availability depends on the services behind it. When one is slow or down, Auralis tries another and keeps playing where it can. The")}{' '}<Link to="/status">{t("status page")}</Link> {' '}{t("shows what is happening and how the last 90 days went.")}</p>
      </Section>
    </Page>
  );
}

export function Privacy() {
  return (
    <Page title={t("Privacy")}>
      <p className="text-[18px] text-ink-0">{t("Listening needs nothing from you. An account is optional, and when you make one, here is exactly what it keeps.")}</p>
      <Section title={t("Without an account")}>
        <ul>
          <li>{t("Likes, playlists, history and recent searches stay in this browser (local storage). Nothing is uploaded.")}</li>
          <li>{t("The service keeps a short-lived anonymous session so it can rate-limit abuse. It carries no personal data and is not stored in a database.")}</li>
          <li>{t("To recognise a song, a few seconds of audio are sent for identification and discarded. They are not saved.")}</li>
        </ul>
      </Section>
      <Section title={t("With an account")}>
        <ul>
          <li><strong>{t("Your email")}</strong> {' '}{t("and a")}{' '}<strong>{t("salted hash")}</strong> {' '}{t("of your password (never the password). The display name is the part of your email before the @, and your avatar is generated from your account.")}</li>
          <li><strong>{t("Your listening")}</strong>{t(": which tracks you played, when, and for how long, plus what you liked and searched for. This is what recommendations are built from.")}</li>
          <li>{t("It is used to personalise Auralis for you. It is not sold, shared with advertisers, or used to profile you elsewhere.")}</li>
          <li>{t("Sign-in sessions are random tokens. Only a hash of each is stored, and they expire after 30 days.")}</li>
        </ul>
      </Section>
      <Section title={t("Your control")}>
        <ul>
          <li><strong>{t("Export")}</strong> {' '}{t("your library any time from Profile.")}</li>
          <li><strong>{t("Remove")}</strong> {' '}{t("the library from this device from Profile, or clear your browser's site data.")}</li>
          <li><strong>{t("Delete your account")}</strong> {' '}{t("from Profile. It erases your account, sign-ins, history, likes and searches from the server.")}</li>
        </ul>
      </Section>
      <Section title={t("Security")}>
        <p>{t("Everything travels over HTTPS. Browser storage is not an encrypted vault and is readable by anyone using your browser profile, so on a shared device sign out and remove the library when you are done. No independent security certification is claimed.")}</p>
      </Section>
    </Page>
  );
}

export function Terms() {
  return (
    <Page title={t("Terms")}>
      <Section title={t("What you are using")}>
        <p>{t("Auralis is a listening app for music published publicly. It is free, provided as is, with no warranty of availability or fitness for any particular purpose.")}</p>
      </Section>
      <Section title={t("Your side of it")}>
        <ul>
          <li>{t("Do not use Auralis to download, redistribute or re-upload audio. It streams; it does not authorise copying.")}</li>
          <li>{t("Do not try to bypass rate limits, sessions or signed links, or scrape the service automatically.")}</li>
          <li>{t("Do not use song recognition to record people who have not agreed to it.")}</li>
          <li>{t("Keep your sign-in private. You are responsible for what happens under your account.")}</li>
        </ul>
      </Section>
      <Section title={t("Music and rights")}>
        <p>{t("All audio and metadata belong to the artists, labels and uploaders who published them. Auralis claims no rights over any of it. Rights holders can ask for removal; see")}{' '}<Link to="/dmca">{t("Copyright")}</Link>.</p>
      </Section>
      <Section title={t("Availability and liability")}>
        <p>{t("There is no uptime guarantee or support contract. To the extent the law allows, Auralis is not liable for indirect or consequential loss. Nothing here limits liability that cannot be limited by law.")}</p>
      </Section>
      <Section title={t("Changes")}>
        <p>{t("These terms may change as the service does. The date above shows the current version.")}</p>
      </Section>
    </Page>
  );
}

export function Dmca() {
  return (
    <Page title={t("Copyright")}>
      <Section title={t("How Auralis works with music")}>
        <p>{t("Auralis does not keep a music library. It finds publicly available audio on demand, plays it for the listener who asked, and holds a temporary copy only so playback and seeking are smooth. It cannot grant rights it does not hold.")}</p>
      </Section>
      <Section title={t("Asking for a track to be blocked")}>
        <p>{t("If you own or represent the rights to something that can be played here, send a notice with:")}</p>
        <ul>
          <li>{t("what the work is, and that you own or represent it;")}</li>
          <li>{t("the address of its page on Auralis, or its identifier (the code at the end of the track page's address);")}</li>
          <li>{t("a statement that you believe in good faith the use is not authorised;")}</li>
          <li>{t("your contact details, and a statement that the notice is accurate and that you are authorised to act for the rights holder.")}</li>
        </ul>
        <p>{t("Blocked tracks and artists stop being played by Auralis for everyone. Send notices to the contact address published with this deployment.")}</p>
      </Section>
      <Section title={t("Counter-notice")}>
        <p>{t("If something was blocked by mistake, send its identifier and a short explanation. Mistaken blocks are removed promptly.")}</p>
      </Section>
      <Section title={t("Repeat issues")}>
        <p>{t("Where a pattern of valid notices exists for an artist or uploader, Auralis blocks that artist entirely.")}</p>
      </Section>
    </Page>
  );
}
