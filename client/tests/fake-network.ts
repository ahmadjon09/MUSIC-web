import { vi } from 'vitest';

export interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

type Reply = Response | ((call: Call) => Response | Promise<Response>);

export const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init });

export const problem = (status: number, code: string, message = 'Problem.', headers: Record<string, string> = {}) =>
  json({ error: { code, message } }, { status, headers });

/**
 * A stand-in for the API, installed over `fetch`. Routes are `"METHOD /path"`; a path
 * ignores its query string. `/api/v1/session` answers by default, as the real one does.
 */
export function fakeNetwork(routes: Record<string, Reply> = {}) {
  const calls: Call[] = [];
  const table: Record<string, Reply> = {
    'POST /api/v1/session': () => json({ token: `session-${calls.filter((c) => c.path === '/api/v1/session').length}`, expires_at: Math.floor(Date.now() / 1000) + 3600, verified: true, ttl: 3600 }),
    ...routes,
  };
  const handler = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'https://app.test');
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => (headers[key.toLowerCase()] = value));
    let body: unknown = init.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        /* leave as text */
      }
    }
    const call: Call = { method: (init.method ?? 'GET').toUpperCase(), path: url.pathname, headers, body };
    calls.push(call);
    const reply = table[`${call.method} ${call.path}`];
    if (!reply) return problem(404, 'not_found', 'Not found.');
    return typeof reply === 'function' ? reply(call) : reply.clone();
  });
  vi.stubGlobal('fetch', handler);
  return {
    calls,
    set: (key: string, reply: Reply) => void (table[key] = reply),
    to: (path: string) => calls.filter((c) => c.path === path),
  };
}
