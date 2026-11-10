/**
 * "No tracks" note.
 *
 * An empty catalogue has two different causes that used to look identical: the
 * service refusing this site, or the catalogue source returning nothing. This
 * band says which one it is, in one sentence a listener can act on.
 *
 * It never prints internal detail: no configuration names, no upstream error
 * strings, no hostnames. Rendered on the home page only when its shelves came
 * back empty, so a normal visit never sees it.
 */
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { CatalogDiagnostics } from '../lib/types';

type State = { kind: 'checking' } | { kind: 'ok'; data: CatalogDiagnostics } | { kind: 'blocked' } | { kind: 'failed' };

function describe(state: State): { headline: string; detail: string } | null {
  if (state.kind === 'checking') return null;
  if (state.kind === 'blocked') {
    return {
      headline: 'This site is not authorised to use the service.',
      detail:
        'The service refused the request from this address. Nothing on the page can change that — the status page says whether the service itself is healthy.',
    };
  }
  if (state.kind === 'failed') {
    return {
      headline: 'The service is not answering.',
      detail:
        'It may be starting up. The status page shows the live picture, including how long it has been running.',
    };
  }
  if (state.data.ok) {
    // Upstream is fine, so the emptiness is a filter/refresh artefact, not a fault.
    return null;
  }
  return {
    headline: 'The catalogue returned nothing for this request.',
    detail:
      'The service is reachable and SoundCloud is not answering it. This is upstream of us, not your connection — trying again in a minute usually works.',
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
        const blocked = error instanceof ApiError && (error.code === 'forbidden_origin' || error.status === 403);
        setState(blocked ? { kind: 'blocked' } : { kind: 'failed' });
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
      <a
        href="/status"
        className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
      >
        See the live status page
      </a>
    </aside>
  );
}
