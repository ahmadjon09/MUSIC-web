import { t } from '../lib/i18n';
import { Mic, MicOff, RotateCcw, Search as SearchIcon, Square } from 'lucide-react';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { Artwork } from '../ui/Artwork';
import { Button, buttonClasses } from '../ui/Button';
import { PageHero, usePageTitle } from '../ui/Page';
import { EmptyState } from '../ui/States';
import { Spinner } from '../ui/Spinner';
import { TrackList, usePlayFrom } from '../ui/TrackList';
import { TrackRow } from '../ui/TrackRow';
import { api } from '../lib/api';
import { flattenTracks, useSearchTracks } from '../data/queries';
import { audioLevelMeter, Recognizer, type RecognizerState } from '../features/recognizer';
import type { RecognitionResponse, Track } from '../lib/types';

/** The big round button, with rings that swell with the sound it hears and a ring that fills as the clip does. */
function ListenButton({ state, durationMs, onStart, onStop }: { state: RecognizerState; durationMs: number; onStart: () => void; onStop: () => void }) {
  const listening = state.phase === 'listening';
  const busy = state.phase === 'asking' || state.phase === 'identifying';
  const level = listening ? state.level : 0;
  const progress = listening ? Math.min(1, state.elapsed / durationMs) : 0;
  const C = 2 * Math.PI * 62;
  return (
    <div className="relative mx-auto grid size-56 place-items-center">
      {listening && (
        <>
          {/* Rings: transform and opacity only, so the animation stays on the compositor. */}
          <span aria-hidden className="absolute inset-4 rounded-full bg-accent/20" style={{ transform: `scale(${1 + level * 0.45})`, transition: 'transform 0.12s linear' }} />
          <span aria-hidden className="absolute inset-4 rounded-full bg-accent/10" style={{ transform: `scale(${1 + level * 0.8})`, transition: 'transform 0.18s linear' }} />
        </>
      )}
      <svg viewBox="0 0 140 140" aria-hidden className="absolute inset-0 size-full -rotate-90">
        <circle cx="70" cy="70" r="62" fill="none" strokeWidth="4" className="stroke-surface-3" />
        <circle cx="70" cy="70" r="62" fill="none" strokeWidth="4" strokeLinecap="round" className="stroke-accent" strokeDasharray={C} strokeDashoffset={C * (1 - progress)} style={{ transition: 'stroke-dashoffset 0.12s linear' }} />
      </svg>
      <button
        type="button"
        onClick={listening ? onStop : onStart}
        disabled={busy}
        aria-label={listening ? t("Stop listening") : busy ? t("Working") : t("Start listening")}
        className="relative grid size-32 place-items-center rounded-full bg-accent text-accent-ink shadow-3 transition-transform duration-150 active:scale-95 disabled:opacity-70"
      >
        {busy ? <Spinner size={44} label={t("Working")} className="text-accent-ink" /> : listening ? <Square size={38} fill="currentColor" aria-hidden /> : <Mic size={48} aria-hidden />}
      </button>
    </div>
  );
}

function Found({ response, onAgain }: { response: RecognitionResponse; onAgain: () => void }) {
  const { result, primary, matches } = response;
  const query = [result?.artist, result?.title].filter(Boolean).join(' ').trim();
  const more = useSearchTracks(query);
  const searched = useMemo(() => flattenTracks(more.data), [more.data]);
  const allMatches = useMemo(() => {
    const seen = new Set<string>();
    return [...matches, ...searched].filter((track) => {
      if (track.id === primary?.id || seen.has(track.id)) return false;
      seen.add(track.id);
      return true;
    });
  }, [matches, searched, primary?.id]);
  const everything = useMemo<Track[]>(() => (primary ? [primary, ...allMatches] : allMatches), [primary, allMatches]);
  const label = t("Matches for {v0}", { v0: result?.title ?? 'your song' });
  const play = usePlayFrom(everything, label, '/recognize');
  const cover = result?.cover_url ?? null;
  return (
    <div className="px-4">
      <section aria-labelledby="found-title" className="flex items-center gap-4">
        <Artwork art={cover ? { small: cover, medium: cover, large: cover } : (primary?.artwork ?? null)} seed={primary?.id ?? result?.key ?? result?.title ?? 'found'} priority sizes="104px" className="size-24 shrink-0 shadow-2 sm:size-28" />
        <div className="min-w-0">
          <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-accent-text">{t("Found it")}</p>
          <h2 id="found-title" className="text-[24px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere]">
            {result?.title}
          </h2>
          <p className="text-[16px] text-ink-1">{result?.artist}</p>
          <p className="truncate text-[13px] text-ink-2">{[result?.album, result?.genre, result?.released].filter(Boolean).join(' · ')}</p>
        </div>
      </section>

      {primary ? (
        <section aria-labelledby="best-title" className="mt-5">
          <h3 id="best-title" className="mb-1 text-[13px] font-semibold uppercase tracking-[0.1em] text-ink-2">
            {t("Best match")}</h3>
          <div className="-mx-4 rounded-xl bg-surface-2 py-0.5">
            <TrackRow track={primary} onPlay={() => play(0)} />
          </div>
        </section>
      ) : (
        <div className="mt-5">
          <Link to={`/search?q=${encodeURIComponent(`${result?.artist ?? ''} ${result?.title ?? ''}`.trim())}`} className={buttonClasses({ variant: 'secondary', block: true })}>
            <SearchIcon size={20} aria-hidden /> {t("Search for this song")}</Link>
        </div>
      )}

      {(allMatches.length > 0 || more.isPending) && (
        <section aria-labelledby="more-title" className="-mx-4 mt-6">
          <h3 id="more-title" className="px-4 pb-1 text-[20px] font-bold tracking-tight">
            {t("More results")}</h3>
          <TrackList
            tracks={allMatches}
            label={label}
            href="/recognize"
            hasMore={Boolean(more.hasNextPage)}
            fetchingMore={more.isFetchingNextPage}
            onMore={() => void more.fetchNextPage()}
          />
          {more.isError && allMatches.length === 0 && <p className="px-4 py-3 text-sm text-ink-2">{t("Search for this song")}</p>}
        </section>
      )}

      <div className="mt-4 flex justify-center pb-4">
        <Button variant="secondary" icon={<RotateCcw size={18} aria-hidden />} onClick={onAgain}>
          {t("Listen again")}</Button>
      </div>
    </div>
  );
}

const MESSAGES = {
  offline: ["You're offline", 'Connect to the internet and try again.'],
  busy: ['Easy there', 'That was a lot of listening. Wait a moment and try again.'],
  generic: ["Couldn't identify that", 'Something went wrong on our side. Try again in a moment.'],
} as const;

export default function Recognize() {
  usePageTitle(t('Listen'), {
    description: t('Hold your phone up to a song and Auralis names it, then plays it. Free, fast and private.'),
    keywords: ['identify song', 'song recognition', 'what song is this', 'name this tune', 'music recognition'],
  });
  const recognizer = useMemo(() => new Recognizer({ identify: (clip) => api.recognize(clip), meter: audioLevelMeter }), []);
  const state = useSyncExternalStore(recognizer.subscribe.bind(recognizer), () => recognizer.current);
  // Leaving the screen ends the attempt and gives the microphone back.
  useEffect(() => () => recognizer.cancel(), [recognizer]);

  const idle = state.phase === 'idle' || state.phase === 'asking' || state.phase === 'listening' || state.phase === 'identifying';
  const status =
    state.phase === 'asking' ? t("Waiting for microphone access…") : state.phase === 'listening' ? t("Listening… {v0}s", { v0: Math.max(0, Math.ceil((recognizer.durationMs - state.elapsed) / 1000)) }) : state.phase === 'identifying' ? t("Finding your song…") : state.phase === 'idle' ? t("Tap to listen") : '';

  return (
    <div>
      <PageHero
        eyebrow={t('Name that tune')}
        title={t('Listen')}
        sub={t('Hold your device near the music and we will tell you what it is')}
        aura="139 122 255"
        actions={<Link to="/search" className={buttonClasses({ variant: 'secondary', className: 'h-11 px-4' })}><SearchIcon size={17} aria-hidden /> {t('Search instead')}</Link>}
      />
      <div aria-live="polite" className="sr-only">
        {status}
        {state.phase === 'found' && t("Found {v0} by {v1}", { v0: state.response.result?.title, v1: state.response.result?.artist })}
      </div>

      {idle && (
        <div className="px-4 pt-4 text-center">
          <ListenButton state={state} durationMs={recognizer.durationMs} onStart={() => void recognizer.start()} onStop={() => recognizer.stop()} />
          <p className="mt-5 text-[16px] font-semibold" aria-hidden>
            {status}
          </p>
          <p className="mx-auto mt-1 max-w-xs text-[14px] leading-relaxed text-ink-2">
            {state.phase === 'idle' ? t("We listen for a few seconds. Nothing is kept, and the microphone switches off the moment we are done.") : state.phase === 'listening' ? t("Keep it close and steady.") : ''}
          </p>
          {state.phase === 'listening' && (
            <Button variant="secondary" className="mt-4" onClick={() => recognizer.cancel()}>
              {t("Cancel")}</Button>
          )}
        </div>
      )}

      {state.phase === 'found' && <Found response={state.response} onAgain={() => recognizer.reset()} />}

      {state.phase === 'missed' && (
        <EmptyState
          icon={MicOff}
          title={t("No match this time")}
          body={t("Try again a little closer to the speaker, with less background noise. Or search for it by name.")}
          action={
            <div className="flex flex-wrap justify-center gap-3">
              <Button variant="primary" onClick={() => recognizer.reset()}>
                {t("Try again")}</Button>
              <Link to="/search" className={buttonClasses({ variant: 'secondary' })}>
                {t("Search")}</Link>
            </div>
          }
        />
      )}

      {state.phase === 'blocked' && (
        <EmptyState
          icon={MicOff}
          title={t("Microphone is blocked")}
          body={t("To identify songs, allow microphone access for this site in your browser's settings, then try again. We only listen while you see the countdown.")}
          action={<Button variant="primary" onClick={() => void recognizer.start()}>{t("Try again")}</Button>}
        />
      )}

      {state.phase === 'unsupported' && (
        <EmptyState
          icon={MicOff}
          title={t("This device can't listen here")}
          body={t("Recognition needs a microphone and a secure connection. You can still find the song by searching for the words you remember.")}
          action={<Link to="/search" className={buttonClasses({ variant: 'primary' })}>{t("Search instead")}</Link>}
        />
      )}

      {state.phase === 'failed' && (
        <EmptyState icon={MicOff} title={MESSAGES[state.reason][0]} body={MESSAGES[state.reason][1]} action={<Button variant="primary" onClick={() => recognizer.reset()}>{t("Try again")}</Button>} />
      )}
    </div>
  );
}
