import { defineConfig } from "astro/config";
import node from "@astrojs/node";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { loadEnv } from "vite";
import { deployment } from "./deployment.mjs";
const env = {
  ...loadEnv(
    process.argv.includes("dev") ? "development" : "production",
    process.cwd(),
    "",
  ),
  ...process.env,
};
const deploy = deployment(env);
const internal = deploy.internalApi;
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  session: false,
  site: deploy.site,
  server: { host: "0.0.0.0" },
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
    define: {
      "import.meta.env.PUBLIC_API_BASE": JSON.stringify(""),
      "import.meta.env.API_BASE_INTERNAL": JSON.stringify(internal),
    },
    server: {
      host: true,
      allowedHosts: [".e2b.app"],
      proxy: {
        "/api": { target: internal, changeOrigin: true },
        "/media": { target: internal, changeOrigin: true },
      },
    },
  },
  prefetch: { prefetchAll: false, defaultStrategy: "hover" },
  compressHTML: true,
  devToolbar: { enabled: false },
});
