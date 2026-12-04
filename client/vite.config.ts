import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { deployment } from './scripts/deployment.mjs';
import { staticHeaders } from './scripts/static-headers.ts';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env } as Record<string, string | undefined>;
  // Local dev and E2E preview proxy /api to internalApi when PUBLIC_API_BASE is unset.
  // Production static builds pass PUBLIC_API_BASE (e.g., SPACE_ORIGIN) so browsers talk directly to the API.
  const { publicApi, internalApi } = deployment(env, false);

  const apiProxy = publicApi
    ? undefined
    : { '/api': { target: internalApi, changeOrigin: true, secure: true } };

  return {
    envPrefix: ['VITE_', 'PUBLIC_'],
    define: {
      __API_BASE__: JSON.stringify(publicApi),
      __APP_VERSION__: JSON.stringify(pkg.version),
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
