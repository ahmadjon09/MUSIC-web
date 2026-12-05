import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { deployment } from './scripts/deployment.mjs';
import { staticSitemap } from './scripts/sitemap.ts';
import { staticHeaders } from './scripts/static-headers.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string | undefined>;
  // Production builds (`vite build`) target the backend Space origin directly (no proxy).
  // Local dev (`vite dev`) and E2E preview (`LOCAL_API_PROXY=1`) proxy /api to internalApi.
  const useLocalProxy = env.LOCAL_API_PROXY === '1' || mode !== 'production';
  const { site, publicApi, internalApi } = deployment(env, !useLocalProxy);

  const apiProxy = {
    '/api': { target: internalApi, changeOrigin: true, secure: true },
    '/share': { target: internalApi, changeOrigin: true, secure: true },
    '/s': { target: internalApi, changeOrigin: true, secure: true },
  };

  return {
    envPrefix: ['VITE_', 'PUBLIC_'],
    define: {
      __API_BASE__: JSON.stringify(publicApi),
      __APP_VERSION__: JSON.stringify(pkg.version),
      __TURNSTILE_SITE_KEY__: JSON.stringify(env.PUBLIC_TURNSTILE_SITE_KEY?.trim() || ''),
    },
    resolve: {
      alias: {
        '@': new URL('./src', import.meta.url).pathname,
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      staticHeaders({ apiOrigin: publicApi, turnstile: Boolean(env.PUBLIC_TURNSTILE_SITE_KEY?.trim()) }),
      staticSitemap({ siteOrigin: site, apiOrigin: publicApi }),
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
