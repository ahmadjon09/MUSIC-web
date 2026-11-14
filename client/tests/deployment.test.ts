import { describe, expect, it } from 'vitest';
import { deployment, SPACE_ORIGIN, WORKER_ORIGIN } from '../scripts/deployment.mjs';

describe('deployment origins', () => {
  it('keeps local development on a same-origin proxy to the local API', () => {
    expect(deployment({}, false)).toEqual({
      site: 'http://localhost:5173', publicApi: '', internalApi: 'http://127.0.0.1:7861',
    });
  });

  it('never falls back to loopback when building the Worker', () => {
    expect(deployment({}, true)).toEqual({ site: WORKER_ORIGIN, publicApi: '', internalApi: SPACE_ORIGIN });
  });

  it('honours a custom backend and canonical site', () => {
    expect(deployment({ PUBLIC_SITE_URL: 'https://music.example.com/', API_BASE_INTERNAL: 'https://api.example.com/' }, true))
      .toEqual({ site: 'https://music.example.com', publicApi: '', internalApi: 'https://api.example.com' });
  });

  it('supports explicit direct-to-Space browser requests', () => {
    const result = deployment({ PUBLIC_API_BASE: SPACE_ORIGIN }, true);
    expect(result.publicApi).toBe(SPACE_ORIGIN);
    expect(result.internalApi).toBe(SPACE_ORIGIN);
  });

  it.each(['http://127.0.0.1:7861', 'https://localhost', 'https://[::1]', 'http://api.example.com'])
    ('rejects a non-production upstream: %s', (value) => {
      expect(() => deployment({ API_BASE_INTERNAL: value }, true)).toThrow('public HTTPS');
    });

  it.each(['music.example.com', 'https://music.example.com/path', 'https://user:pass@music.example.com'])
    ('rejects an invalid site origin: %s', (value) => {
      expect(() => deployment({ PUBLIC_SITE_URL: value }, true)).toThrow('origin');
    });

  it('rejects accidental self-proxy loops', () => {
    expect(() => deployment({ API_BASE_INTERNAL: WORKER_ORIGIN }, true)).toThrow('proxy loop');
  });
});
