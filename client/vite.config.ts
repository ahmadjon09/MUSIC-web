import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { deployment } from './scripts/deployment.mjs';
import { staticHeaders } from './scripts/static-headers.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
const testing = Boolean(process.env.VITEST);

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string | undefined>;
  // Which origin the BROWSER calls. Empty means "my own origin", which is the
  // local dev server: it forwards /api to the API so the browser can talk to
  // one origin while you work. A production build always names the API
  // outright (see scripts/deployment.mjs).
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
              // The service worker is written by hand (src/sw.ts), so the cache
              // rules live in one place with the rest of the app's code.
              strategies: 'injectManifest',
              srcDir: 'src',
              filename: 'sw.ts',
              // The big install icons are fetched by the OS when installing, not needed offline.
              includeAssets: ['favicon.svg', 'default-artwork.svg', 'icons/icon-192.png', 'icons/maskable-192.png', 'apple-touch-icon.png'],
              injectManifest: {
                globPatterns: ['**/*.{js,css,html,svg,webmanifest}'],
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
