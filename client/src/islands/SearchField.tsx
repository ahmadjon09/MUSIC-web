/**
 * The search field on /search.
 *
 * The server owns the query (it is in the URL), so this island only handles the
 * affordances that need state: a live clear button, Escape to reset, and quick
 * seeds. The field shell (icon · input · clear) is one focusable surface from
 * `.field` in global.css, with a real focus ring instead of the browser default.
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
    <form action="/search" method="get" role="search" className="mb-7">
      <label htmlFor="q" className="sr-only">
        Search tracks, artists and playlists
      </label>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="field h-12 flex-1 gap-2.5 px-3.5">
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
            className="h-full min-w-0 flex-1 bg-transparent text-[14.5px] text-ink-0 outline-none"
          />
          {value.length > 0 && (
            <button
              type="button"
              onClick={clear}
              aria-label="Clear search"
              className="grid h-7 w-7 shrink-0 place-items-center rounded-full text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink-0"
            >
              <Icon name="x-circle" size={16} />
            </button>
          )}
        </div>
        <button
          type="submit"
          className="press inline-flex h-12 shrink-0 items-center justify-center gap-2 rounded-[12px] bg-accent px-6 text-[13.5px] font-semibold text-[var(--color-accent-ink)] transition-colors hover:brightness-105"
        >
          <Icon name="search" size={15} className="sm:hidden" />
          Search
        </button>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span id="search-hint" className="mr-0.5 text-[11.5px] text-ink-2">
          Try
        </span>
        {seeds.map((seed) => (
          <a
            key={seed}
            href={`/search?q=${encodeURIComponent(seed)}`}
            className="rounded-full border border-line px-2.5 py-1 text-[11.5px] text-ink-1 transition-colors hover:border-line-strong hover:bg-surface-2 hover:text-ink-0"
          >
            {seed}
          </a>
        ))}
        <span className="ml-auto hidden items-center gap-1 text-[11px] text-ink-2 sm:flex">
          <kbd className="rounded border border-line px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          opens the quick palette
        </span>
      </div>
    </form>
  );
}
