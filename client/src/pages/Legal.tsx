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
        <p className="mt-1 text-[13px] text-ink-2">Last updated {UPDATED}</p>
        <div className="mt-5 space-y-5 text-[15.5px] leading-relaxed text-ink-1 [&_h2]:mb-1.5 [&_h2]:text-[18px] [&_h2]:font-bold [&_h2]:text-ink-0 [&_li]:ml-5 [&_li]:list-disc [&_li]:pl-1 [&_a]:font-semibold [&_a]:text-accent-text [&_a]:underline-offset-2 hover:[&_a]:underline">{children}</div>
        <nav aria-label="Legal" className="mt-8 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-4 text-[14px]">
          {LINKS.map(([to, label]) => (
            <Link key={to} to={to} className="inline-flex min-h-11 min-w-11 items-center justify-center font-semibold text-ink-1 hover:text-ink-0">
              {label}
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
    <Page title="About">
      <p className="text-[18px] text-ink-0">Auralis is a player, not a platform. Listening to a song should not mean installing something, or sitting through an advertisement for a product you already decided not to buy.</p>
      <Section title="What it does">
        <ul>
          <li>Search millions of tracks and play them in a fast, installable app.</li>
          <li>Hold your phone up to music and find out what it is.</li>
          <li>Build playlists on your device, and get recommendations drawn from what you actually listen to.</li>
          <li>Create an account with just an email and a password to keep your library in step across devices.</li>
        </ul>
      </Section>
      <Section title="Honest limits">
        <p>Auralis streams music; it does not host a catalogue of its own and does not offer downloads. Availability depends on the services behind it. When one is slow or down, Auralis tries another and keeps playing where it can. The <Link to="/status">status page</Link> shows what is happening and how the last 90 days went.</p>
      </Section>
    </Page>
  );
}

export function Privacy() {
  return (
    <Page title="Privacy">
      <p className="text-[18px] text-ink-0">Listening needs nothing from you. An account is optional, and when you make one, here is exactly what it keeps.</p>
      <Section title="Without an account">
        <ul>
          <li>Likes, playlists, history and recent searches stay in this browser (local storage). Nothing is uploaded.</li>
          <li>The service keeps a short-lived anonymous session so it can rate-limit abuse. It carries no personal data and is not stored in a database.</li>
          <li>To recognise a song, a few seconds of audio are sent for identification and discarded. They are not saved.</li>
        </ul>
      </Section>
      <Section title="With an account">
        <ul>
          <li><strong>Your email</strong> and a <strong>salted hash</strong> of your password (never the password). The display name is the part of your email before the @, and your avatar is generated from your account.</li>
          <li><strong>Your listening</strong>: which tracks you played, when, and for how long, plus what you liked and searched for. This is what recommendations are built from.</li>
          <li>It is used to personalise Auralis for you. It is not sold, shared with advertisers, or used to profile you elsewhere.</li>
          <li>Sign-in sessions are random tokens. Only a hash of each is stored, and they expire after 30 days.</li>
        </ul>
      </Section>
      <Section title="Your control">
        <ul>
          <li><strong>Export</strong> your library any time from Profile.</li>
          <li><strong>Remove</strong> the library from this device from Profile, or clear your browser&apos;s site data.</li>
          <li><strong>Delete your account</strong> from Profile. It erases your account, sign-ins, history, likes and searches from the server.</li>
        </ul>
      </Section>
      <Section title="Security">
        <p>Everything travels over HTTPS. Browser storage is not an encrypted vault and is readable by anyone using your browser profile, so on a shared device sign out and remove the library when you are done. No independent security certification is claimed.</p>
      </Section>
    </Page>
  );
}

export function Terms() {
  return (
    <Page title="Terms">
      <Section title="What you are using">
        <p>Auralis is a listening app for music published publicly. It is free, provided as is, with no warranty of availability or fitness for any particular purpose.</p>
      </Section>
      <Section title="Your side of it">
        <ul>
          <li>Do not use Auralis to download, redistribute or re-upload audio. It streams; it does not authorise copying.</li>
          <li>Do not try to bypass rate limits, sessions or signed links, or scrape the service automatically.</li>
          <li>Do not use song recognition to record people who have not agreed to it.</li>
          <li>Keep your sign-in private. You are responsible for what happens under your account.</li>
        </ul>
      </Section>
      <Section title="Music and rights">
        <p>All audio and metadata belong to the artists, labels and uploaders who published them. Auralis claims no rights over any of it. Rights holders can ask for removal; see <Link to="/dmca">Copyright</Link>.</p>
      </Section>
      <Section title="Availability and liability">
        <p>There is no uptime guarantee or support contract. To the extent the law allows, Auralis is not liable for indirect or consequential loss. Nothing here limits liability that cannot be limited by law.</p>
      </Section>
      <Section title="Changes">
        <p>These terms may change as the service does. The date above shows the current version.</p>
      </Section>
    </Page>
  );
}

export function Dmca() {
  return (
    <Page title="Copyright">
      <Section title="How Auralis works with music">
        <p>Auralis does not keep a music library. It finds publicly available audio on demand, plays it for the listener who asked, and holds a temporary copy only so playback and seeking are smooth. It cannot grant rights it does not hold.</p>
      </Section>
      <Section title="Asking for a track to be blocked">
        <p>If you own or represent the rights to something that can be played here, send a notice with:</p>
        <ul>
          <li>what the work is, and that you own or represent it;</li>
          <li>the address of its page on Auralis, or its identifier (the code at the end of the track page&apos;s address);</li>
          <li>a statement that you believe in good faith the use is not authorised;</li>
          <li>your contact details, and a statement that the notice is accurate and that you are authorised to act for the rights holder.</li>
        </ul>
        <p>Blocked tracks and artists stop being played by Auralis for everyone. Send notices to the contact address published with this deployment.</p>
      </Section>
      <Section title="Counter-notice">
        <p>If something was blocked by mistake, send its identifier and a short explanation. Mistaken blocks are removed promptly.</p>
      </Section>
      <Section title="Repeat issues">
        <p>Where a pattern of valid notices exists for an artist or uploader, Auralis blocks that artist entirely.</p>
      </Section>
    </Page>
  );
}
