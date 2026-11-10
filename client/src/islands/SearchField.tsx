/**
 * The search field on /search.
 *
 * The server owns the query (it is in the URL), so this island only handles the
 * affordances that need state: a live clear button, Escape to reset, and quick
 * seeds. The field shell (icon · input · clear) is one focusable surface from
 * `.field` in global.css, with a real focus ring instead of the browser default.
 *
 * On a phone the whole form docks to the bottom of the viewport — see
 * `.search-dock` in global.css — because a search box at the top of a 6-inch
 * screen is the one control nobody can reach with one hand. That is also why
 * the submit button folds into the field there and expands on wider screens.
 */

import { useRef, useState } from 'react';
import { Icon } from './Icon';

interface Props {
  initialQuery?: string;
  seeds?: string[];
}

const DEFAULT_SEEDS = ['lo-fi', 'house', 'ambient', 'hip-hop', 'jazz', 'techno', 'soul', 'drum & bass'];

export default function SearchField({ initialQuery = '', seeds = DEFAULT_SEEDS }: Props) {
  const [value, setValue] = useState(initialQuery);
  const inputRef = useRef<HTMLInputElement | null>(null);

  function clear() {
    setValue('');
    inputRef.current?.focus();
  }

  return (
    <form action="/search" method="get" role="search" className="mb-7 lg:mb-6">
      <label htmlFor="q" className="sr-only">
        Search tracks, artists and playlists
      </label>

      <div className="flex items-stretch gap-2">
        <div className="field h-13 flex-1 gap-2.5 px-4">
          <Icon name="search" size={17} className="shrink-0 text-ink-2" />
          <input
            ref={inputRef}
            id="q"
            name="q"
            type="search"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && value) {
                event.preventDefault();
                clear();
              }
            }}
            placeholder="Track, artist or playlist"
            autoComplete="off"
            enterKeyHint="search"
            maxLength={120}
            aria-describedby="search-hint"
            className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-ink-0 outline-none placeholder:text-ink-2"
          />
          {value.length > 0 && (
            <button
              type="button"
              onClick={clear}
              aria-label="Clear search"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink-0"
            >
              <Icon name="x-circle" size={16} />
            </button>
          )}
          {/* Phone: submit lives inside the field, so the dock stays one row. */}
          <button
            type="submit"
            aria-label="Search"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent text-[var(--color-accent-ink)] transition active:scale-95 lg:hidden"
          >
            <Icon name="arrow-right" size={17} strokeWidth={2.2} />
          </button>
        </div>
        <button
          type="submit"
          className="press hidden h-13 shrink-0 items-center justify-center gap-2 rounded-[12px] bg-accent px-6 text-[13.5px] font-semibold text-[var(--color-accent-ink)] transition-colors hover:brightness-105 lg:inline-flex"
        >
          Search
        </button>
      </div>

      <div className="search-seeds mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] lg:flex-wrap lg:overflow-visible">
        <span id="search-hint" className="mr-0.5 shrink-0 text-[11.5px] text-ink-2">
          Try
        </span>
        {seeds.map((seed) => (
          <a
            key={seed}
            href={`/search?q=${encodeURIComponent(seed)}`}
            className="shrink-0 rounded-full border border-line px-3 py-1.5 text-[12px] text-ink-1 transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-ink-0"
          >
            {seed}
          </a>
        ))}
        <span className="ml-auto hidden items-center gap-1 text-[11px] text-ink-2 lg:flex">
          <kbd className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          opens the quick palette
        </span>
      </div>
    </form>
  );
}
