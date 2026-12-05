import { readFileSync } from 'node:fs';
import { deployment } from './scripts/deployment.mjs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const useLocalProxy = process.env.LOCAL_API_PROXY === '1';
const production = !useLocalProxy && process.env.NODE_ENV === 'production';
const { site, publicApi, internalApi } = deployment(process.env, production);

/** @type {import('next').NextConfig} */
const nextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  ...(process.env.NODE_ENV === 'production'
    ? { output: 'export' }
    : {
        async rewrites() {
          return {
            beforeFiles: ['api', 'share', 's'].map((prefix) => ({
              source: `/${prefix}/:path*`,
              destination: `${internalApi}/${prefix}/:path*`,
            })),
            fallback: [{ source: '/:path*', destination: '/' }],
          };
        },
      }),
  distDir: process.env.NODE_ENV === 'production' ? 'dist/client' : '.next',
  env: {
    PUBLIC_SITE_URL: site,
    PUBLIC_API_BASE: publicApi,
  },
  allowedDevOrigins: ['*.e2b.app'],
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  webpack(config, { webpack }) {
    config.plugins.push(
      new webpack.DefinePlugin({
        __API_BASE__: JSON.stringify(publicApi),
        __APP_VERSION__: JSON.stringify(pkg.version),
        __TURNSTILE_SITE_KEY__: JSON.stringify(process.env.PUBLIC_TURNSTILE_SITE_KEY?.trim() || ''),
      }),
    );
    return config;
  },
};

export default nextConfig;
