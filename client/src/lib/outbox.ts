/**
 * The app's one outbox for account events (plays, likes, searches).
 *
 * `EventQueue` (events.ts) holds the logic; this wires it to the API, the signed-in
 * account and localStorage, and to the page lifecycle: a tab that is being hidden or
 * closed flushes with `keepalive`, so the last few seconds of listening still arrive.
 */
import { api, getAccountId } from './api';
import { EventQueue } from './events';

export const outbox = new EventQueue({
  send: (events, options) => api.sendEvents(events, options),
  accountId: getAccountId,
  storage: typeof localStorage === 'undefined' ? null : localStorage,
});

/**
 * Flush when the page is hidden or closing, and when the connection returns.
 * `beforeHide` runs first: the audio engine uses it to record the current play's
 * progress, so the last seconds of listening are in the queue before it is sent.
 */
export function installOutboxLifecycle(beforeHide?: () => void): () => void {
  const hide = () => {
    beforeHide?.();
    void outbox.flush({ keepalive: true, force: true });
  };
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') hide();
  };
  const onOnline = () => void outbox.flush({ force: true });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', hide);
  window.addEventListener('online', onOnline);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('online', onOnline);
  };
}
