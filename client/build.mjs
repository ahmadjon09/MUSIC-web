import { spawnSync } from "node:child_process";
if (process.env.WORKERS_CI === "1" || process.env.WORKERS_CI === "true") {
  await import("./build-redirect.mjs");
} else {
  const result = spawnSync(
    process.execPath,
    ["node_modules/astro/bin/astro.mjs", "build"],
    { stdio: "inherit", env: process.env },
  );
  process.exit(result.status ?? 1);
}
