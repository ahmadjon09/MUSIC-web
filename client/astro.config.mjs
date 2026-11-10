// Adapter is selectable: Cloudflare for production, Node for the local sandbox
// preview (the workerd dev server exceeds this environment's memory budget).
import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import react from '@astrojs/react';
import icon from 'astro-icon';
import tailwindcss from '@tailwindcss/vite';
import { loadEnv } from 'vite';
import { deployment } from './deployment.mjs';
import { lucideIconList } from './src/lib/icon-names.ts';

const mode = process.argv.includes('dev') ? 'development' : 'production';
const buildEnv = { ...loadEnv(mode, process.cwd(), ''), ...process.env };

const useCloudflare = process.env.ADAPTER === 'cloudflare';
const deploy = deployment(buildEnv, useCloudflare);
const cloudflare = useCloudflare
  ? (await import('@astrojs/cloudflare')).default
  : null;

/** @type {import('astro/config').AstroUserConfig} */
const config = {
  output: 'server',
  server: { host: '0.0.0.0' },
  // The app keeps its API session in the browser (see src/lib/api.ts) and never
  // uses Astro sessions. Disabling them stops the Cloudflare adapter from
  // requiring/auto-provisioning a "SESSION" KV namespace at deploy time,
  // which is a needless failure point for this app.
  session: false,
  site: deploy.site,
  adapter: cloudflare
    ? cloudflare({ imageService: 'passthrough' })
    : node({ mode: 'standalone' }),
  integrations: [
    react(),
    // Lucide data is inlined at build time, so pages ship no icon JavaScript.
    // The include list is the app's whole vocabulary — a typo in a page fails
    // the build instead of rendering an empty box.
    icon({ include: { lucide: lucideIconList } }),
  ],
  vite: {
    plugins: [tailwindcss()],
    // Explicit build-time constants: Wrangler runtime vars alone cannot change
    // browser bundles or import.meta.env values. Never publish all of process.env.
    define: {
      'import.meta.env.PUBLIC_SITE_URL': JSON.stringify(deploy.site),
      'import.meta.env.PUBLIC_API_BASE': JSON.stringify(deploy.publicApi),
      'import.meta.env.API_BASE_INTERNAL': JSON.stringify(deploy.internalApi),
    },
    ssr: { noExternal: [] },
    build: { cssMinify: 'lightningcss' },
    // The player calls the API from the browser, so in local development the
    // client and the API must share an origin: requests to /api are proxied to
    // the Space-equivalent backend. In production the client is served from
    // Cloudflare and calls PUBLIC_API_BASE directly (the API answers CORS).
    server: {
      // Bind on all interfaces and accept the sandbox preview host, so the dev
      // server is reachable through the proxied preview URL (Vite rejects
      // unknown Host headers by default).
      host: true,
      allowedHosts: ['.e2b.app'],
      // Only when the app has no separate public API origin; otherwise the
      // browser goes straight to the Space and this route would shadow it.
      proxy: process.env.PUBLIC_API_BASE
        ? {}
        : {
            '/api': {
              target: process.env.API_BASE_INTERNAL || 'http://127.0.0.1:7861',
              changeOrigin: true,
              ws: false,
            },
          },
    },
  },
  prefetch: { prefetchAll: false, defaultStrategy: 'hover' },
  compressHTML: true,
  devToolbar: { enabled: false },
};

export default defineConfig(config);
