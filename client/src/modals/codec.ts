/**
 * Modals are history entries, and their state is the URL.
 *
 * Everything that overlays a page (the full player, the queue, a track's menu, a
 * form dialog, the search overlay …) is one `?modal=` value. Stacked modals repeat
 * the parameter in order, bottom first:
 *
 *     /library?tab=likes&modal=player&modal=track.p0123456789abcdef
 *
 * Because the whole state is in the address, refreshing and following a shared link
 * restore exactly what was on screen, and the browser's Back button, which walks
 * history entries, closes the topmost modal and nothing else.
 *
 * Nothing from the URL is trusted: a value is shown only if its kind is known and
 * every argument matches that kind's pattern. Anything else is dropped, which is how
 * an invalid modal route "falls back gracefully to the parent page".
 */

export const MODAL_PARAM = 'modal';
/** Deeper than this is never legitimate; it is how a malicious link would try to stack the screen. */
export const MAX_DEPTH = 4;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const oneOf = (...allowed: string[]) => (value: string) => allowed.includes(value);

interface Spec {
  /** One validator per argument, in order. Optional arguments come last. */
  args: ((value: string) => boolean)[];
  required: number;
}

const SPECS = {
  /** The full-screen player. */
  player: { args: [], required: 0 },
  /** The play queue. */
  queue: { args: [], required: 0 },
  /** Synced lyrics for the current track. */
  lyrics: { args: [], required: 0 },
  /** A track's actions: play next, queue, like, add to playlist, share … */
  track: { args: [(v) => ID.test(v)], required: 1 },
  /** Choose a playlist for a track. */
  add: { args: [(v) => ID.test(v)], required: 1 },
  /** Name a new playlist, optionally starting it with a track. */
  'new-playlist': { args: [(v) => ID.test(v)], required: 0 },
  /** Rename a local playlist. */
  rename: { args: [(v) => ID.test(v)], required: 1 },
  /** Ask before something destructive: `confirm.<action>[.<id>]`. */
  confirm: {
    args: [oneOf('delete-playlist', 'clear-history', 'clear-device', 'sign-out', 'remove-like', 'delete-account'), (v) => ID.test(v)],
    required: 1,
  },
  /** Sign in or create an account. */
  auth: { args: [oneOf('login', 'register')], required: 0 },
  /** Edit the signed-in listener's display name and avatar. */
  'edit-profile': { args: [], required: 0 },
  /**
   * Frame a picked picture before it is saved: a profile photo (`crop.avatar`) or a
   * playlist cover (`crop.playlist`). The file cannot ride in the address, so it waits in
   * `src/features/cropSession.ts`; this value only says what is being framed.
   */
  crop: { args: [oneOf('avatar', 'playlist')], required: 1 },
  /** Share a track (the default), a playlist or an artist: `share.<id>[.track|playlist|artist]`. */
  share: { args: [(v) => ID.test(v), oneOf('track', 'playlist', 'artist')], required: 1 },
  /** A cover at full size. */
  image: { args: [(v) => ID.test(v)], required: 1 },
  /** The search overlay. */
  search: { args: [], required: 0 },
  /** Light, dark or follow the device. */
  theme: { args: [], required: 0 },
  /** Playback speed. */
  speed: { args: [], required: 0 },
  /** How to install the app. */
  install: { args: [], required: 0 },
  /** Sort order for the library. */
  sort: { args: [oneOf('recent', 'title', 'artist')], required: 0 },
} as const satisfies Record<string, Spec>;

export type ModalKind = keyof typeof SPECS;
export const MODAL_KINDS = Object.keys(SPECS) as ModalKind[];

export interface ModalEntry {
  kind: ModalKind;
  args: string[];
  /** The URL form, e.g. `track.p0123…`. Unique per distinct modal. */
  token: string;
}

export function isModalKind(value: string): value is ModalKind {
  return Object.prototype.hasOwnProperty.call(SPECS, value);
}

/** Parse one `kind[.arg[.arg]]` value, or null when it is not a valid modal. */
export function parseToken(token: string): ModalEntry | null {
  if (typeof token !== 'string' || token.length > 160) return null;
  const [kind = '', ...args] = token.split('.');
  if (!isModalKind(kind)) return null;
  const spec: Spec = SPECS[kind];
  if (args.length < spec.required || args.length > spec.args.length) return null;
  for (let i = 0; i < args.length; i += 1) {
    if (!spec.args[i]!(args[i]!)) return null;
  }
  return { kind, args, token: [kind, ...args].join('.') };
}

export function makeToken(kind: ModalKind, ...args: (string | undefined)[]): string {
  const clean = args.filter((a): a is string => typeof a === 'string' && a.length > 0);
  return [kind, ...clean].join('.');
}

function paramsOf(search: string | URLSearchParams): URLSearchParams {
  return typeof search === 'string' ? new URLSearchParams(search) : new URLSearchParams(search.toString());
}

/** The valid modals in `search`, bottom of the stack first. Never throws. */
export function parseModals(search: string | URLSearchParams): ModalEntry[] {
  const out: ModalEntry[] = [];
  for (const raw of paramsOf(search).getAll(MODAL_PARAM)) {
    const entry = parseToken(raw);
    if (!entry) continue;
    if (out[out.length - 1]?.token === entry.token) continue; // the same sheet twice in a row is a mistake
    out.push(entry);
    if (out.length >= MAX_DEPTH) break;
  }
  return out;
}

/** `search` with its modals replaced by `entries` and every other parameter kept in place. */
export function withModals(search: string | URLSearchParams, entries: readonly ModalEntry[]): string {
  const source = paramsOf(search);
  const params = new URLSearchParams();
  for (const [key, value] of source) if (key !== MODAL_PARAM) params.append(key, value);
  for (const entry of entries) params.append(MODAL_PARAM, entry.token);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const stripModals = (search: string | URLSearchParams): string => withModals(search, []);

/** `search` with one more modal on top. */
export function pushModal(search: string | URLSearchParams, token: string): string {
  const entry = parseToken(token);
  const stack = parseModals(search);
  return withModals(search, entry ? [...stack, entry].slice(-MAX_DEPTH) : stack);
}

/** `search` without its topmost modal. */
export function popModal(search: string | URLSearchParams): string {
  return withModals(search, parseModals(search).slice(0, -1));
}

/**
 * The tidy version of `search`, or null when it is already tidy. A link with a bogus
 * modal in it is cleaned in place so the address bar never shows something the app
 * ignored.
 */
export function tidySearch(search: string): string | null {
  const raw = paramsOf(search).getAll(MODAL_PARAM);
  if (raw.length === 0) return null;
  const clean = withModals(search, parseModals(search));
  const normalised = paramsOf(search).toString();
  return clean === (normalised ? `?${normalised}` : '') ? null : clean;
}
