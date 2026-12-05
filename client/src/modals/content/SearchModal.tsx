import { t } from '../../lib/i18n';
import { ArrowLeft, Clock, Compass, Library, Mic, Palette, Search, TrendingUp, X, type LucideIcon } from 'lucide-react';
import { Fragment, useMemo, useState, type KeyboardEvent } from 'react';
import { useSuggestions } from '../../data/queries';
import { artistPath, trackPath } from '../../lib/nav';
import { useLibrary } from '../../stores/library';
import { Artwork } from '../../ui/Artwork';
import { IconButton } from '../../ui/Button';
import { useDebounced } from '../../ui/hooks';
import { Spinner } from '../../ui/Spinner';
import { useModals } from '../useModals';

interface Item {
  id: string;
  label: string;
  hint?: string;
  icon: 'search' | 'recent' | 'track' | 'artist' | 'nav';
  navIcon?: LucideIcon;
  go: () => void;
  track?: Parameters<typeof Artwork>[0]['art'];
  seed?: string;
}

/**
 * Quick search: type, see matches as you go, or tap something you searched before.
 * A phone gets it full screen; a desktop gets a palette near the top. It is a combobox
 * for the keyboard: arrows move through the list, Enter picks, Escape (or Back) closes.
 */
export default function SearchModal() {
  const { goTo, close, replaceTop } = useModals();
  const [text, setText] = useState('');
  const [active, setActive] = useState(-1);
  const q = text.trim();
  const settled = useDebounced(q, 120);
  const suggestions = useSuggestions(settled);
  const recent = useLibrary((s) => s.searches);

  const search = (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    useLibrary.getState().recordSearch(clean);
    goTo(`/search?q=${encodeURIComponent(clean)}`);
  };

  const jumps: Item[] = [
    { id: 'n:charts', label: t('Charts'), icon: 'nav', navIcon: TrendingUp, go: () => goTo('/charts') },
    { id: 'n:genres', label: t('Genres'), icon: 'nav', navIcon: Compass, go: () => goTo('/genres') },
    { id: 'n:library', label: t('Library'), icon: 'nav', navIcon: Library, go: () => goTo('/library') },
    { id: 'n:recognize', label: t('Identify a song'), icon: 'nav', navIcon: Mic, go: () => goTo('/recognize') },
    { id: 'n:theme', label: t('Appearance'), icon: 'nav', navIcon: Palette, go: () => replaceTop('theme') },
  ];

  const items = useMemo<Item[]>(() => {
    if (!q) return [...recent.slice(0, 8).map((term) => ({ id: `r:${term}`, label: term, icon: 'recent' as const, go: () => search(term) })), ...jumps];
    const out: Item[] = [{ id: 'q', label: t("Search for “{v0}”", { v0: q }), icon: 'search', go: () => search(q) }];
    for (const artist of suggestions.data?.artists.slice(0, 3) ?? []) {
      out.push({ id: `a:${artist.id}`, label: artist.username, hint: t("Artist"), icon: 'artist', go: () => goTo(artistPath(artist)), seed: artist.id, track: { medium: artist.avatar_url, small: artist.avatar_url } });
    }
    for (const track of suggestions.data?.tracks.slice(0, 6) ?? []) {
      out.push({ id: `t:${track.id}`, label: track.title, hint: track.artist.username, icon: 'track', go: () => goTo(trackPath(track)), seed: track.id, track: track.artwork });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, recent, suggestions.data, goTo, replaceTop]);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => (i + 1) % Math.max(1, items.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (i <= 0 ? items.length - 1 : i - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      (items[active] ?? items[0])?.go() ?? search(q);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-14 flex-none items-center gap-1 px-2 pt-[var(--sat)] md:pt-0">
        <IconButton label={t("Close search")} onClick={close}>
          <ArrowLeft size={24} aria-hidden />
        </IconButton>
        <div className="relative min-w-0 flex-1">
          <Search size={18} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-2" />
          <input
            type="search"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-controls="quick-results"
            aria-activedescendant={active >= 0 && items[active] ? `qs-${items[active]!.id}` : undefined}
            aria-label={t("Search songs, artists and playlists")}
            placeholder={t("Songs, artists, playlists")}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            maxLength={120}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActive(-1);
            }}
            onKeyDown={onKey}
            data-autofocus
            className="h-11 w-full rounded-full bg-surface-2 pl-10 pr-10 text-[16px] placeholder:text-ink-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 [&::-webkit-search-cancel-button]:hidden"
          />
          {text && (
            <button type="button" aria-label={t("Clear")} onClick={() => { setText(''); setActive(-1); }} className="absolute right-0 top-0 grid size-11 place-items-center text-ink-2 hover:text-ink-0">
              <X size={18} aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="scroller min-h-0 flex-1 px-2 pb-[calc(var(--sab)+12px)]" data-scroll>
        {!q && recent.length > 0 && (
          <div className="flex items-center justify-between px-3 pb-1 pt-3">
            <h2 className="text-[13px] font-semibold uppercase tracking-[0.1em] text-ink-2">{t("Recent searches")}</h2>
            <button type="button" onClick={() => useLibrary.getState().clearSearches()} className="min-h-11 rounded-full px-3 text-[13px] font-semibold text-ink-1 hover:text-ink-0">
              {t("Clear")}</button>
          </div>
        )}
        {!q && recent.length === 0 && <p className="px-4 py-10 text-center text-[15px] leading-relaxed text-ink-2">{t("Search for a song, an artist or a mood.")}</p>}
        <ul id="quick-results" role="listbox" aria-label={t("Suggestions")}>
          {items.map((item, i) => (
            <Fragment key={item.id}>
            {!q && i === items.length - jumps.length && (
              <li role="presentation" className="px-3 pb-1 pt-3">
                <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-ink-2">{t('Jump to')}</span>
              </li>
            )}
            <li role="presentation">
              <button
                id={`qs-${item.id}`}
                role="option"
                aria-selected={i === active}
                type="button"
                onClick={item.go}
                onMouseMove={() => setActive(i)}
                className={`flex min-h-14 w-full items-center gap-3 rounded-lg px-3 text-left ${i === active ? 'bg-surface-2' : 'hover:bg-surface-2'}`}
              >
                {item.icon === 'track' || item.icon === 'artist' ? (
                  <Artwork art={item.track} seed={item.seed ?? item.id} round={item.icon === 'artist'} sizes="44px" className="size-11 shrink-0" />
                ) : item.icon === 'nav' && item.navIcon ? (
                  <span className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-2 text-ink-1">
                    <item.navIcon size={20} aria-hidden />
                  </span>
                ) : (
                  <span className="grid size-11 shrink-0 place-items-center text-ink-2">{item.icon === 'recent' ? <Clock size={20} aria-hidden /> : <Search size={20} aria-hidden />}</span>
                )}
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-medium">{item.label}</span>
                  {item.hint && <span className="block truncate text-[13px] text-ink-1">{item.hint}</span>}
                </span>
              </button>
            </li>
            </Fragment>
          ))}
        </ul>
        {q && suggestions.isFetching && (
          <div className="grid place-items-center py-4">
            <Spinner size={20} label={t("Searching")} />
          </div>
        )}
      </div>
    </div>
  );
}
