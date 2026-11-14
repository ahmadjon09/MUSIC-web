/**
 * "No tracks" diagnostics band.
 *
 * An empty catalogue has two very different causes and they looked identical in
 * the UI: the API refusing us (origin/auth) or the API being healthy but the
 * upstream returning nothing. This band asks the API which one it is and says so
 * in one sentence, with the machine reason attached. Rendered on the home page
 * only when its shelves came back empty, so a normal visit never sees it.
 *
 * Deliberately quiet: one line of text, no alarm styling, no retry storm. A
 * listener should read it as "here is what is going on", not as an error page.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { CatalogDiagnostics } from '../lib/types';

type State =
  | { kind: 'checking' }
  | { kind: 'ok'; data: CatalogDiagnostics }
  | { kind: 'blocked'; message: string; code: string }
  | { kind: 'failed'; message: string };

function describe(state: State): { headline: string; detail: string } | null {
  if (state.kind === 'checking') return null;
  if (state.kind === 'blocked') {
    return {
      headline: 'This site is not allowed to use the API.',
      detail: `The API answered ${state.code}. Its origin allow-list (ALLOWED_ORIGINS on the server) does not include this site — that is a server setting, not something this page can fix.`,
    };
  }
  if (state.kind === 'failed') {
    return {
      headline: 'The API is not answering.',
      detail: `${state.message} If the Space is asleep it wakes on the next request; otherwise check the Space logs.`,
    };
  }
  if (state.data.ok) {
    // Upstream is fine, so the emptiness is a filter/refresh artefact, not a fault.
    return null;
  }
  const failing = Object.entries(state.data.checks)
    .filter(([, check]) => !check.ok)
    .map(([name, check]) => (check.error ? `${name}: ${check.error}` : `${name}: returned nothing`));
  const upstream = state.data.upstream;
  const upstreamNote = upstream.last_error
    ? ` Last upstream error: ${upstream.last_error}.`
    : '';
  return {
    headline: 'The catalogue upstream returned no tracks.',
    detail: `${failing.join(' · ')}.${upstreamNote} This is SoundCloud's side of the wire, not your connection.`,
  };
}

export default function DiagnosticsNotice() {
  const [state, setState] = useState<State>({ kind: 'checking' });

  useEffect(() => {
    let cancelled = false;
    api
      .catalogDiagnostics()
      .then((data) => {
        if (!cancelled) setState({ kind: 'ok', data });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError) {
          const blocked = error.code === 'forbidden_origin' || error.status === 403;
          setState(
            blocked
              ? { kind: 'blocked', message: error.message, code: error.code }
              : { kind: 'failed', message: error.message },
          );
          return;
        }
        setState({ kind: 'failed', message: 'The request failed for an unknown reason.' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const copy = describe(state);
  if (!copy) return null;

  return (
    <aside
      role="status"
      className="mb-6 rounded-[12px] border border-line bg-surface-1 px-4 py-3 text-[12.5px] leading-relaxed"
    >
      <p className="font-medium text-ink-0">{copy.headline}</p>
      <p className="mt-1 text-ink-2">{copy.detail}</p>
    </aside>
  );
}
