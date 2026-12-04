import { describe, expect, it } from 'vitest';
import { buildOrigins, deployment, requirePublicApi, SITE_ORIGIN, SPACE_ORIGIN } from '../scripts/deployment.mjs';

describe('deployment origins', () => {
  it('keeps local development on a same-origin proxy to the local API', () => {
    expect(deployment({}, false)).toEqual({
      site: 'http://localhost:5173', publicApi: '', internalApi: 'http://127.0.0.1:7861',
    });
  });

  it('requires the API origin before anything is published: the browser calls it directly', () => {
    expect(() => requirePublicApi({})).toThrow('PUBLIC_API_BASE');
  });

  it('uses the API origin that was given', () => {
    expect(deployment({ PUBLIC_API_BASE: SPACE_ORIGIN }, true)).toEqual({
      site: SITE_ORIGIN, publicApi: SPACE_ORIGIN, internalApi: SPACE_ORIGIN,
    });
  });

  it('honours a custom backend and canonical site', () => {
    expect(deployment({ PUBLIC_SITE_URL: 'https://music.example.com/', PUBLIC_API_BASE: 'https://api.example.com/' }, true))
      .toEqual({ site: 'https://music.example.com', publicApi: 'https://api.example.com', internalApi: 'https://api.example.com' });
  });

  it.each(['http://127.0.0.1:7861', 'https://localhost', 'https://[::1]', 'http://api.example.com'])
    ('rejects a non-production upstream: %s', (value) => {
      expect(() => deployment({ PUBLIC_API_BASE: value }, true)).toThrow('public HTTPS');
    });

  it.each(['music.example.com', 'https://music.example.com/path', 'https://user:pass@music.example.com'])
    ('rejects an invalid site origin: %s', (value) => {
      expect(() => deployment({ PUBLIC_SITE_URL: value }, true)).toThrow('origin');
    });

  it('rejects a build whose API and site are the same address', () => {
    expect(() => deployment({ PUBLIC_SITE_URL: SITE_ORIGIN, PUBLIC_API_BASE: SITE_ORIGIN }, true)).toThrow();
  });
});

describe('the origins a build is made against', () => {
  it('lets the local preview and the browser suites build without an API origin', () => {
    // They use the same-origin proxy, which the preview forwards to the API.
    expect(buildOrigins({})).toEqual({
      site: 'http://localhost:5173', publicApi: '', internalApi: 'http://127.0.0.1:7861',
    });
  });

  it('holds a build that names the API to the production rules', () => {
    expect(buildOrigins({ PUBLIC_API_BASE: SPACE_ORIGIN })).toEqual({
      site: SITE_ORIGIN, publicApi: SPACE_ORIGIN, internalApi: SPACE_ORIGIN,
    });
    expect(() => buildOrigins({ PUBLIC_API_BASE: 'http://127.0.0.1:7861' })).toThrow('public HTTPS');
  });
});
