export const LISTENING_TTL = 12 * 60 * 60 * 1000;
interface Entry<T> { at: number; value: T }
const memory = new Map<string, Entry<unknown>>();
const pending = new Map<string, Promise<unknown>>();
export function readSnapshot<T>(key: string): Entry<T> | null {
  try {
    const entry = memory.get(key) ?? JSON.parse(localStorage.getItem(key) ?? 'null');
    if (entry && Number.isFinite(entry.at) && Date.now() >= entry.at && Date.now() - entry.at < LISTENING_TTL) {
      memory.set(key, entry);
      return entry as Entry<T>;
    }
  } catch { /* Storage can be unavailable. */ }
  return null;
}
export async function listeningSnapshot<T>(key: string, load: () => Promise<T>, refresh = false): Promise<T> {
  if (pending.has(key)) return pending.get(key) as Promise<T>;
  const cached = readSnapshot<T>(key);
  if (!refresh && cached) return cached.value;
  const request = load().then(value => {
    const entry = { at: Date.now(), value };
    memory.set(key, entry);
    try { localStorage.setItem(key, JSON.stringify(entry)); } catch { /* Keep memory copy. */ }
    return value;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

/** Forget every snapshot whose key starts with `prefix` (memory and storage). Picks are personal: sign-in and sign-out clear them. */
export function clearSnapshots(prefix: string): void {
  for (const key of [...memory.keys()]) if (key.startsWith(prefix)) memory.delete(key);
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
  } catch { /* Storage can be unavailable. */ }
}
