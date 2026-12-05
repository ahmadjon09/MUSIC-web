import { t } from '../lib/i18n';
import { CloudMoon, Crosshair, MoonStar, Shuffle, Sparkles, Zap, type LucideIcon } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { Track } from '../lib/types';
import { usePlayer } from '../stores/player';
import { toast } from '../stores/toast';
import { Artwork } from '../ui/Artwork';

interface Mood {
  id: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  genres: string[];
  /** A neighbouring mood used to fill the mix when its own genres are thin. */
  near: string[];
  gradient: [string, string];
}

const MOODS: Mood[] = [
  { id: 'chill', label: 'Chill mood', hint: 'Slow down', icon: CloudMoon, genres: ['lo-fi', 'lofi', 'ambient', 'jazz', 'acoustic', 'soul'], near: ['focus'], gradient: ['hsl(219 48% 30%)', 'hsl(193 44% 20%)'] },
  { id: 'focus', label: 'Focus', hint: 'Head down', icon: Crosshair, genres: ['lo-fi', 'lofi', 'ambient', 'classical', 'jazz'], near: ['chill'], gradient: ['hsl(148 32% 25%)', 'hsl(196 36% 18%)'] },
  { id: 'energy', label: 'Energy', hint: 'Turn it up', icon: Zap, genres: ['house', 'techno', 'hip-hop', 'pop', 'dance', 'electronic'], near: ['night'], gradient: ['hsl(16 58% 34%)', 'hsl(34 66% 24%)'] },
  { id: 'night', label: 'Night', hint: 'After hours', icon: MoonStar, genres: ['hip-hop', 'house', 'techno', 'r&b', 'soul', 'pop'], near: ['energy'], gradient: ['hsl(268 42% 30%)', 'hsl(245 38% 17%)'] },
];

const normal = (value: string | null): string => (value ?? '').trim().toLowerCase();

/** Moods are a lens on what is already loaded: no request, no spinner, instant. */
function mixFor(mood: Mood, tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const near = new Set(MOODS.filter((other) => mood.near.includes(other.id)).flatMap((other) => other.genres));
  const matched: Track[] = [];
  const neighbours: Track[] = [];
  const rest: Track[] = [];
  for (const track of tracks) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    const genre = normal(track.genre);
    (mood.genres.includes(genre) ? matched : near.has(genre) ? neighbours : rest).push(track);
  }
  // A mood should sound like itself: neighbours pad a thin genre, and the rest of the
  // catalogue only appears when there is barely anything to work with.
  const pool = matched.length >= 6 ? [...matched, ...neighbours] : [...matched, ...neighbours, ...rest];
  return pool.filter((track) => track.playable).slice(0, 16);
}

function MoodCard({ mood, tracks }: { mood: Mood; tracks: Track[] }) {
  const Icon = mood.icon;
  const mix = mixFor(mood, tracks);
  if (mix.length === 0) return null;
  const covers = mix.slice(0, 3);
  return (
    <button
      type="button"
      data-testid="mood-card"
      onClick={() => {
        usePlayer.getState().playQueue(mix, 0, { label: t('{v0} mix', { v0: t(mood.label) }), href: '/' });
        toast.success(t('Playing {v0}', { v0: t('{v0} mix', { v0: t(mood.label) }) }));
      }}
      aria-label={t('Play {v0} mix, {count} tracks', { v0: t(mood.label), count: mix.length })}
      className="group relative flex min-h-[136px] flex-col justify-between overflow-hidden rounded-2xl p-3.5 text-left text-white shadow-2 transition-transform duration-200 active:scale-[0.98] hover:-translate-y-0.5"
      style={{ backgroundImage: `linear-gradient(140deg, ${mood.gradient[0]}, ${mood.gradient[1]})` } as CSSProperties}
    >
      <span aria-hidden className="absolute -right-7 -top-7 size-24 rounded-full border border-white/15 bg-white/10 opacity-70 transition-transform duration-500 group-hover:scale-125" />
      <span aria-hidden className="absolute inset-0 bg-[radial-gradient(120%_90%_at_0%_100%,rgb(255_255_255/0.12),transparent_60%)]" />
      <span className="relative flex items-center justify-between">
        <span className="grid size-9 place-items-center rounded-full bg-white/15 backdrop-blur-sm">
          <Icon size={18} aria-hidden />
        </span>
        <span className="flex -space-x-2" aria-hidden>
          {covers.map((track, i) => (
            <span key={track.id} className="block" style={{ transform: `rotate(${(i - 1) * 5}deg)` }}>
              <Artwork art={track.artwork} seed={track.id} sizes="32px" className="size-8 rounded-full ring-2 ring-black/20" />
            </span>
          ))}
        </span>
      </span>
      <span className="relative mt-5 block">
        <span className="flex items-center gap-1.5 text-[17px] font-bold leading-tight">
          {t(mood.label)}
          <Sparkles size={13} className="text-white/60 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-1 text-[11.5px] font-medium text-white/70">
          <span>{t(mood.hint)}</span>
          <span className="tabular-nums">{t('{count} tracks', { count: mix.length })}</span>
        </span>
      </span>
      <span aria-hidden className="absolute bottom-3.5 right-3.5 grid size-8 place-items-center rounded-full bg-white/15 opacity-0 backdrop-blur-sm transition-opacity group-hover:opacity-100">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
      </span>
    </button>
  );
}

/**
 * Four ways into the catalogue that are not "here is a list of songs": pick a mood and
 * a mix is already playing, built from the charts the phone has in hand. It is a real
 * queue (the player, autoplay and history all treat it like any other), not a radio
 * endpoint with its own state to lose.
 */
export function MoodMixer({ tracks }: { tracks: Track[] }) {
  if (tracks.length < 4) return null;
  return (
    <section aria-labelledby="moods-title" className="mt-8 px-4">
      <div className="mb-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="moods-title" className="text-[20px] font-bold leading-tight tracking-tight">
            {t('Tune your moment')}
          </h2>
          <p className="text-[13px] text-ink-2">{t('Pick a mood. The mix builds itself.')}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            const pool = [...tracks].filter((track) => track.playable);
            for (let i = pool.length - 1; i > 0; i -= 1) {
              const j = Math.floor(Math.random() * (i + 1));
              [pool[i], pool[j]] = [pool[j]!, pool[i]!];
            }
            usePlayer.getState().playQueue(pool, 0, { label: t('Surprise me'), href: '/' });
            toast.success(t('Surprise me'));
          }}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-surface-2 px-3.5 text-[12.5px] font-semibold text-ink-1 transition-colors hover:bg-surface-3 hover:text-ink-0"
        >
          <Shuffle size={15} aria-hidden /> <span className="hidden min-[380px]:inline">{t('Surprise me')}</span>
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {MOODS.map((mood) => (
          <MoodCard key={mood.id} mood={mood} tracks={tracks} />
        ))}
      </div>
    </section>
  );
}
