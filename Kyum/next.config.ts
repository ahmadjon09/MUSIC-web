import type { NextConfig } from "next";

/**
 * Kyum ships as static files (Cloudflare Pages / any static host): no worker,
 * no server runtime. Every page is pre-rendered; data comes from the API at
 * run time, exactly like the player being route-based — the shell survives,
 * only the route changes.
 */
const nextConfig: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
