export function recordEvent(track_id: string, kind: 'play' | 'skip' | 'like'): void {
  if (typeof window === 'undefined') return;
  void fetch('/api/v1/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ track_id, kind }), keepalive: true }).catch(() => {});
}
