import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { deployment, WORKER_ORIGIN } from './scripts/deployment.mjs';
import { staticHeaders } from './scripts/static-headers.ts';

// This callback is serialized into the service worker, where `self` is available.
declare const self: { location: { origin: string } };

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const testing = Boolean(process.env.VITEST);

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string | undefined>;
  // Which origin the BROWSER calls. Empty means "my own origin": /api/* is served by
  // the Worker in production and proxied by this dev server locally.
  const { publicApi, internalApi } = deployment(env, false);

  const apiProxy = publicApi
    ? undefined
    : { '/api': { target: internalApi, changeOrigin: true, secure: true } };

  return {
    // `PUBLIC_*` keeps the variable names the deployment docs already use.
    envPrefix: ['VITE_', 'PUBLIC_'],
    define: {
      __API_BASE__: JSON.stringify(publicApi),
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        '@': new URL('./src', import.meta.url).pathname,
        // The PWA plugin is off while testing, so the module it generates has to come from somewhere.
        ...(testing ? { 'virtual:pwa-register': new URL('./tests/stubs/pwa-register.ts', import.meta.url).pathname } : {}),
      },
    },
    plugins: [
      { name: 'auralis-social-image', transformIndexHtml: (html) => html.replaceAll('%SITE_ORIGIN%', env.PUBLIC_SITE_URL?.trim() ? deployment(env, false).site : WORKER_ORIGIN) },
      react(),
      tailwindcss(),
      staticHeaders({ apiOrigin: publicApi, turnstile: Boolean(env.PUBLIC_TURNSTILE_SITE_KEY?.trim()) }),
      ...(testing
        ? []
        : [
            VitePWA({
              // The player must never be reloaded under a listener: a new version
              // waits until they accept it (see src/pwa.ts).
              registerType: 'prompt',
              injectRegister: false,
              manifest: false,
              // The big install icons are fetched by the OS when installing, not needed offline.
              includeAssets: ['favicon.svg', 'default-artwork.png', 'icons/icon-192.png', 'icons/maskable-192.png', 'apple-touch-icon.png'],
              workbox: {
                globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
                navigateFallback: '/index.html',
                // The API, the service worker itself and anything with a file extension are not pages.
                navigateFallbackDenylist: [/^\/api\//, /^\/sw\.js$/, /\/[^/?]+\.[^/]+$/],
                cleanupOutdatedCaches: true,
                runtimeCaching: [
                  {
                    // Revalidate covers: a temporary placeholder can later become a real image.
                    urlPattern: ({ url }) => url.pathname.startsWith('/api/v1/art/'),
                    handler: 'StaleWhileRevalidate',
                    options: {
                      cacheName: 'auralis-art-v1',
                      expiration: { maxEntries: 500, maxAgeSeconds: 30 * 24 * 3600 },
                      cacheableResponse: { statuses: [200] },
                    },
                  },
                  {
                    // Reuse public catalogue reads for five minutes to avoid repeat downloads.
                    // Never account data, tickets or streams, and never a request that
                    // carries the account token: those answers belong to one person.
                    urlPattern: ({ url, request }) =>
                      request.method === 'GET' &&
                      url.origin === self.location.origin &&
                      !request.headers.has('x-auth-token') &&
                      /^\/api\/v1\/(charts|genres|search|tracks|artists|playlists|uptime)(\/|$)/.test(url.pathname),
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'auralis-catalogue-v2',
                      expiration: { maxEntries: 250, maxAgeSeconds: 5 * 60 },
                      cacheableResponse: { statuses: [200] },
                    },
                  },
                ],
              },
            }),
          ]),
    ],
    build: {
      outDir: 'dist/client',
      emptyOutDir: true,
      target: 'es2022',
      chunkSizeWarningLimit: 600,
    },
    server: {
      host: true,
      port: 5173,
      // The sandbox preview is served from a proxied host name.
      allowedHosts: ['.e2b.app'],
      proxy: apiProxy,
    },
    preview: {
      host: true,
      port: 4173,
      allowedHosts: ['.e2b.app'],
      proxy: apiProxy,
    },
    test: {
      environment: 'node',
      setupFiles: ['./vitest.setup.ts'],
      include: ['tests/**/*.test.{ts,tsx}'],
      css: false,
      restoreMocks: true,
    },
  };
});
